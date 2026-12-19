/* Actual Accounting renderer, isolated static assets and synthetic ledger only. */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync,mkdirSync,readFileSync,writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
const root=fileURLToPath(new URL('../',import.meta.url)),artifacts=path.join(root,'tmp/money-ledger-state',new Date().toISOString().replace(/[:.]/g,'-'));mkdirSync(artifacts,{recursive:true});
const chromePath=[process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].filter(Boolean).find(existsSync);assert.ok(chromePath);
const token=readFileSync(path.join(root,'app/js/workspaces.js'),'utf8').match(/store\.js\?v=([^"]+)/u)[1],tenant='client-chicagoshots',calls=[],blocked=[],errors=[],pause=ms=>new Promise(r=>setTimeout(r,ms));
let loseInvoiceResponse=false,loseMatchResponse=false,holdMatch=false,releaseMatch=null;
let loseIssueResponse=false,holdIssue=false,releaseIssue=null,invoiceVersion=1;
let loseVoidResponse=false,holdVoid=false,releaseVoid=null,voidAuthorityUnavailable=false;
let holdReceiptFile=false,releaseReceiptFile=null;
let loseDraftEditResponse=false,holdDraftEdit=false,releaseDraftEdit=null;
let loseRecordedPaymentResponse=false,holdRecordedPayment=false,releaseRecordedPayment=null;
let loseExpenseResponse=false,holdExpenseResponse=false,releaseExpense=null;
let loseProjectLinkResponse=false,holdProjectLinkResponse=false,releaseProjectLink=null;
let loseInvoiceLinkResponse=false,holdInvoiceLinkResponse=false,releaseInvoiceLink=null;
const invoiceAttempts=new Map();
const matchAttempts=new Map();
const issueAttempts=new Map();
const voidAttempts=new Map();
const draftEditAttempts=new Map();
const recordedPaymentAttempts=new Map();
const expenseAttempts=new Map();
const projectLinkAttempts=new Map();
const invoiceLinkAttempts=new Map();
const receiptFiles=new Map(),receiptFileReads=[];
let overdueLedgerMode='ready';
let mode='error',connection='configuration_required',failWrite=false,hold=null,finish=null,rows=[],version=0,invoices=[],invoiceMode='ready',invoiceDenial=null,origin,browser,cdp,checks=0;
const check=(v,n)=>{assert.ok(v,n);checks++;};
const documentFor=t=>({schemaVersion:1,tenantId:t,version,transactions:rows.filter(r=>r.tenantId===t),updatedAt:new Date().toISOString(),summary:{},importBatches:[],audit:[]});
const invoice=(index=0,currency='USD')=>({id:'invoice-'+index,number:'INV-'+String(index+1).padStart(4,'0'),tenantId:tenant,status:index===0?'paid':'draft',clientName:'Synthetic invoice client '+index,clientEmail:'invoice@example.invalid',clientAddress:'Synthetic location',issueDate:'2026-12-07',dueDate:'2026-12-21',currency,lineItems:[{description:'Production scope <img src=x onerror=alert(1)>',quantity:1,unitPriceMinor:12345,amountMinor:12345}],subtotalMinor:12345,taxRatePct:0,taxMinor:0,discountMinor:0,totalMinor:12345,notes:'Original invoice terms and full production context.',source:'phantom_ai',createdAt:'2026-12-07T17:00:00Z',createdBy:'synthetic',updatedAt:'2026-12-07T17:00:00Z'});
const paymentId='00000000-0000-4000-8000-000000000901',targetInvoiceId='00000000-0000-4000-8000-000000000902';
const foreignInvoiceId='00000000-0000-4000-8000-000000000903',voidInvoiceId='00000000-0000-4000-8000-000000000904';
const secondPaymentId='00000000-0000-4000-8000-000000000905';
const smallInvoiceId='00000000-0000-4000-8000-000000000906';
const otherTenant='other-synthetic-business';
const expenseProjectId='00000000-0000-4000-8000-000000001001';
const expenseClientId='00000000-0000-4000-8000-000000001002';
const expenseProjectTitle='Field coverage for QA Athletics';
const expenseSecondProjectId='00000000-0000-4000-8000-000000001004';
const expenseSecondClientId='00000000-0000-4000-8000-000000001005';
const expenseSecondProjectTitle='Studio portraits for QA Musicians';
const importedExpenseId='00000000-0000-4000-8000-000000001101';
const transferExpenseId='00000000-0000-4000-8000-000000001102';
const providerExpenseId='00000000-0000-4000-8000-000000001103';
const projectLinkPath=id=>'/api/finance/transactions/'+id+'/project-link';
const fixtureProjects=new Map([
 [expenseProjectId,{title:expenseProjectTitle,customer:'QA Athletics',clientContactId:expenseClientId}],
 [expenseSecondProjectId,{title:expenseSecondProjectTitle,customer:'QA Musicians',clientContactId:expenseSecondClientId}],
]);
const expensesPath='/api/finance/expenses';
const recordsPath='/api/business-workspaces/records';
const matchPath=id=>'/api/finance/transactions/'+id+'/invoice-match';
const receiptPath=id=>'/api/finance/transactions/'+id+'/receipt';
const issuePath=id=>'/api/invoices/'+id+'/issue';
const voidPath=id=>'/api/invoices/'+id+'/void';
const draftEditPath=id=>'/api/invoices/'+id+'/draft';
const recordPaymentPath=id=>'/api/invoices/'+id+'/payments';
const invoiceLinkPath=id=>'/api/invoices/'+id+'/project-link';
const invoiceDocument=t=>({tenantId:t,version:invoiceVersion,invoices:invoices.filter(row=>row.tenantId===t)});
const mutableCalls=since=>calls.slice(since).filter(call=>!['GET','HEAD'].includes(call.method));
const paymentRow=(id, description, fields={})=>({
 id,tenantId:tenant,description,date:'2026-12-07',createdAt:'2026-12-07T17:00:00Z',amountMinor:4500,currency:'USD',
 category:'Service income',account:'Studio checking',source:'file_import',sourceReference:'fixture:'+id,testMode:false,
 voidedAt:null,reconciliationStatus:'unreconciled',...fields,
});
const eligibleFixturePayment=row=>row && !row.voidedAt && !row.testMode && row.amountMinor>0 && ['Sales income','Service income'].includes(row.category);
const eligibleFixtureInvoice=(invoice,payment)=>invoice && invoice.status!=='void' && invoice.currency===payment.currency
 && invoice.totalMinor>=payment.amountMinor+rows.filter(row=>row!==payment&&row.tenantId===payment.tenantId&&row.invoiceMatch?.invoiceId===invoice.id)
   .reduce((total,row)=>total+row.amountMinor,0);
const server=createServer(async(req,res)=>{const u=new URL(req.url,'http://localhost'),json=(status,value)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));};
 if(u.pathname==='/qa'){
  res.writeHead(200,{'content-type':'text/html'});
  res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <link rel="stylesheet" href="/app/phantom.css"><link rel="stylesheet" href="/app/business-workspaces.css">
    <link rel="stylesheet" href="/app/enterprise-workspace.css">
    <style>
      body{margin:0;background:var(--pf-black,#0d141a)}
      main{max-width:1180px;margin:auto;padding:16px;box-sizing:border-box}
    </style>
    <div data-workspace-page-body><main id="mount"></main></div>
    <script type="module">
      import {WORKSPACE_DEFS,openSavedInvoiceRecord} from "/app/js/workspaces.js";
      import {ctx,session,store} from "/app/js/store.js?v=${token}";
      window.qa={tenant:"${tenant}",role:"owner",identity:"A",store,
        mount(){
          document.documentElement.dataset.business=qa.tenant;
          ctx.session={database:true,orgId:qa.tenant,orgRole:qa.role,sessionId:"synthetic-"+qa.identity,userId:"fixture-"+qa.identity};
          session.set({...ctx.session,token:"synthetic-token-"+qa.identity});
          qa.render();
        },
        render(){WORKSPACE_DEFS.money.render(document.querySelector("#mount"),qa.render)},
        openProjectInvoice(invoiceId,projectId){
          return openSavedInvoiceRecord(invoiceId,{host:document.querySelector("[data-saved-invoices]"),
            rerender:qa.render,isCurrent:()=>true,projectId});
        }
      };
      qa.mount();
    </script></html>`);
  return;
 }
 if(u.pathname.startsWith('/app/')){const file=path.resolve(root,'.'+u.pathname);if(!file.startsWith(path.resolve(root,'app')+path.sep)||!existsSync(file)){res.writeHead(404);res.end();return;}res.writeHead(200,{'content-type':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'application/octet-stream'});res.end(readFileSync(file));return;}
 if(u.pathname==='/favicon.ico'){res.writeHead(204);res.end();return;}
 const body=['POST','DELETE','PATCH'].includes(req.method)?JSON.parse(await new Promise(resolve=>{let s='';req.on('data',c=>s+=c);req.on('end',()=>resolve(s||'{}'));})):null,t=u.searchParams.get('tenant_id')||body?.tenant_id||tenant;const verifyPayments=u.pathname==='/api/finance/ledger'&&u.searchParams.get('verify_payments')==='1';
 calls.push({path:u.pathname,method:req.method,tenant:t,body,...(verifyPayments?{verifyPayments,
  scopedPaymentRead:req.headers['x-phantomforce-business']===t&&
   req.headers.authorization==='Bearer synthetic-token-A'&&req.headers['x-phantomforce-session']==='synthetic-A',
 }: {})});
 if(u.pathname==='/api/connections/status')return json(200,{ok:true,tenant_id:t,connectors:['finance-bank','finance-card'].map(id=>({id,state:connection}))});
 if(u.pathname===recordsPath&&req.method==='GET'){
  const canManage=!['Bearer synthetic-token-expense-reader','Bearer synthetic-token-link-reader','Bearer synthetic-token-invoice-link-reader'].includes(req.headers.authorization);
  const project={kind:'project',tenantId:t,businessId:t,ws:t,status:'complete',version:1,
   completedOn:'2026-12-10',createdAt:'2026-12-09T17:00:00Z'};
  const records=t===tenant?[...Array.from(fixtureProjects,([id,details])=>({...project,id,...details})),{
   ...project,id:'00000000-0000-4000-8000-000000001003',tenantId:otherTenant,businessId:otherTenant,ws:otherTenant,
   title:'Private project from another business',
  }]:[];
  return json(200,{ok:true,tenant_id:t,canManage,records});
 }
 if(u.pathname===expensesPath&&req.method==='POST'){
  if(t!==tenant||req.headers['x-phantomforce-business']!==t||
    req.headers['x-phantomforce-session']!=='synthetic-expense-owner'||
    req.headers.authorization!=='Bearer synthetic-token-expense-owner')return json(403,{ok:false});
  const {request_id:key,spent_on:date,description,amount_minor:amount,currency,category,account,
   project_id:projectId,receipt_reference:reference,attachment}=body;
  if(!key||!description||!Number.isSafeInteger(amount)||amount<=0||!category||!currency||
    (projectId&&projectId!==expenseProjectId))return json(400,{ok:false});
  const respond=(transaction,replayed)=>json(200,{ok:true,tenant_id:t,transaction_id:transaction.id,replayed,document:documentFor(t)});
  const previous=expenseAttempts.get(key);
  if(previous){
   if(previous.signature!==JSON.stringify(body))return json(409,{ok:false,error:'The expense request changed.'});
   return respond(previous.transaction,true);
  }
  const id=randomUUID(),at=new Date().toISOString();
  const transaction=paymentRow(id,description,{date,amountMinor:-amount,currency,category,account:account||'Manual ledger',
   source:'manual',sourceReference:null,createdAt:at,createdBy:'synthetic',
   ...(projectId?{projectId,projectTitle:expenseProjectTitle,clientContactId:expenseClientId}:{})});
  if(attachment||reference){
   transaction.receipt={id:randomUUID(),reference:reference||attachment.file_name,url:null,savedAt:at,savedBy:'synthetic'};
   if(attachment){
    const bytes=Buffer.from(attachment.content_base64,'base64');
    transaction.receipt.attachment={fileName:attachment.file_name,mediaType:attachment.media_type,byteLength:bytes.length,
     sha256:createHash('sha256').update(bytes).digest('hex')};
    receiptFiles.set(id,bytes);
   }
  }
  rows.push(transaction);version++;
  expenseAttempts.set(key,{signature:JSON.stringify(body),transaction});
  if(loseExpenseResponse){loseExpenseResponse=false;return json(503,{ok:false});}
  if(holdExpenseResponse){
   holdExpenseResponse=false;
   releaseExpense=()=>{if(!res.destroyed)respond(transaction,false);};
   return;
  }
  return respond(transaction,false);
 }
 const projectLinkRoute=/^\/api\/finance\/transactions\/([^/]+)\/project-link$/u.exec(u.pathname);
 if(projectLinkRoute&&req.method==='PATCH'){
  if(t!==tenant||req.headers['x-phantomforce-business']!==t||
    req.headers.authorization!=='Bearer synthetic-token-link-owner'||
    req.headers['x-phantomforce-session']!=='synthetic-link-owner')return json(403,{ok:false});
  const row=rows.find(item=>item.tenantId===t&&item.id===decodeURIComponent(projectLinkRoute[1]));
  if(!row)return json(404,{ok:false});
  const signature=JSON.stringify(body);
  const {project_id:projectId,expected_link_revision:expectedRevision,request_id:key}=body;
  if(!/^[0-9a-f-]{36}$/u.test(key||''))return json(400,{ok:false});
  const currentAttempt=projectLinkAttempts.get(key);
  const response=(attempt,replayed)=>({ok:true,tenant_id:t,transaction_id:attempt.transactionId,
   project_id:attempt.projectId,project_link_revision:attempt.revision,replayed,document:documentFor(t)});
  if(currentAttempt){
   if(currentAttempt.signature!==signature||currentAttempt.transactionId!==row.id)return json(409,{ok:false,code:'EXPENSE_PROJECT_LINK_RETRY_CONFLICT'});
   return json(200,response(currentAttempt,true));
  }
  if((row.projectLinkRevision??null)!==expectedRevision)return json(409,{ok:false,code:'EXPENSE_PROJECT_LINK_CONFLICT',error:'The saved project assignment changed.'});
  if(row.testMode||row.voidedAt||row.amountMinor>=0||row.invoiceMatch||
    (projectId!==null&&['Transfer','Owner draw','Refund','Sales income','Service income'].includes(row.category)))return json(409,{ok:false});
  const project=fixtureProjects.get(projectId);
  if(projectId!==null&&!project)return json(404,{ok:false,error:'Choose a saved project in this workspace.'});
  if(project)Object.assign(row,{projectId,projectTitle:project.title,clientContactId:project.clientContactId});
  else for(const key of ['projectId','projectTitle','clientContactId'])delete row[key];
  row.projectLinkRevision=randomUUID();
  version++;
  const attempt={transactionId:row.id,projectId,revision:row.projectLinkRevision,signature};
  projectLinkAttempts.set(key,attempt);
  if(loseProjectLinkResponse){loseProjectLinkResponse=false;return json(503,{ok:false});}
  if(holdProjectLinkResponse){
   holdProjectLinkResponse=false;
   releaseProjectLink=()=>{if(!res.destroyed)json(200,response(attempt,false));};
   return;
  }
  return json(200,response(attempt,false));
 }
 const invoiceLinkRoute=/^\/api\/invoices\/([^/]+)\/project-link$/u.exec(u.pathname);
 if(invoiceLinkRoute&&req.method==='PATCH'){
  if(t!==tenant||req.headers['x-phantomforce-business']!==t||
    req.headers.authorization!=='Bearer synthetic-token-invoice-link-owner'||
    req.headers['x-phantomforce-session']!=='synthetic-invoice-link-owner')return json(403,{ok:false,code:'INVOICE_PROJECT_LINK_SCOPE'});
  const saved=invoices.find(row=>row.id===decodeURIComponent(invoiceLinkRoute[1])&&row.tenantId===t);
  if(!saved)return json(404,{ok:false,code:'INVOICE_PROJECT_LINK_NOT_FOUND'});
  const {project_id:projectId,expected_updated_at:expected,request_id:key}=body;
  if(!/^[0-9a-f-]{36}$/u.test(key||'')||!Number.isFinite(Date.parse(expected))||
    (projectId!==null&&!/^[0-9a-f-]{36}$/u.test(projectId||''))||Object.keys(body).length!==4){
   return json(400,{ok:false,code:'INVOICE_PROJECT_LINK_INVALID'});
  }
  const signature=JSON.stringify(body);
  const respond=(attempt,replayed)=>({ok:true,tenant_id:t,invoice:saved,document:invoiceDocument(t),
   appliedProjectId:attempt.projectId,appliedUpdatedAt:attempt.appliedUpdatedAt,changed:attempt.changed,replayed});
  const prior=invoiceLinkAttempts.get(key);
  if(prior){
   if(prior.invoiceId!==saved.id||prior.signature!==signature)return json(409,{ok:false,code:'INVOICE_PROJECT_LINK_RETRY_CONFLICT'});
   return json(200,respond(prior,true));
  }
  if(saved.updatedAt!==expected)return json(409,{ok:false,code:'INVOICE_PROJECT_LINK_STALE',error:'The saved invoice changed. Refresh the invoice.'});
  if(saved.status==='void')return json(409,{ok:false,code:'INVOICE_PROJECT_LINK_STATUS_CONFLICT'});
  const project=fixtureProjects.get(projectId);
  if(projectId!==null&&!project)return json(404,{ok:false,code:'INVOICE_PROJECT_LINK_NOT_FOUND'});
  if(project&&saved.clientContactId&&saved.clientContactId!==project.clientContactId){
   return json(409,{ok:false,code:'INVOICE_PROJECT_LINK_CLIENT_CONFLICT',error:'The selected project belongs to a different client.'});
  }
  const changed=(saved.projectId??null)!==projectId;
  if(changed){
   if(projectId===null)delete saved.projectId;
   else saved.projectId=projectId;
   saved.updatedAt=new Date(Math.max(Date.now(),Date.parse(expected)+1)).toISOString();
  }
  invoiceVersion++;
  const attempt={invoiceId:saved.id,projectId,appliedUpdatedAt:saved.updatedAt,changed,signature};
  invoiceLinkAttempts.set(key,attempt);
  if(loseInvoiceLinkResponse){loseInvoiceLinkResponse=false;return json(503,{ok:false});}
  if(holdInvoiceLinkResponse){
   holdInvoiceLinkResponse=false;
   releaseInvoiceLink=()=>{if(!res.destroyed)json(200,respond(attempt,false));};
   return;
  }
  return json(200,respond(attempt,false));
 }
 if(u.pathname==='/api/invoices'&&req.method==='POST'){
  const key=body.idempotencyKey;
  if(!key||body.invoice.status!=='draft')return json(400,{ok:false});
  let saved=invoiceAttempts.get(key);
  const created=!saved;
  if(created){
   const draft=body.invoice,lineItems=draft.lineItems.map(row=>({...row,amountMinor:Math.round(row.quantity*row.unitPriceMinor)}));
   const subtotalMinor=lineItems.reduce((sum,row)=>sum+row.amountMinor,0);
   saved={...invoice(42,draft.currency),...draft,lineItems,subtotalMinor,totalMinor:subtotalMinor,tenantId:t};
   invoiceAttempts.set(key,saved);
   invoices.push(saved);
   invoiceVersion++;
   if(loseInvoiceResponse){loseInvoiceResponse=false;return json(503,{ok:false});}
  }
  return json(200,{ok:true,tenant_id:t,created,invoice:saved,document:invoiceDocument(t)});
 }
 const issueRoute=/^\/api\/invoices\/([^/]+)\/issue$/u.exec(u.pathname);
 if(issueRoute&&req.method==='POST'){
  if(t!==tenant||req.headers.authorization==='Bearer synthetic-token-payment-reader')return json(403,{ok:false});
  const saved=invoices.find(row=>row.id===issueRoute[1]&&row.tenantId===t);
  if(!saved)return json(404,{ok:false});
  const {issued_on:issuedOn,expected_updated_at:expectedUpdatedAt,request_id:requestId,mode}=body;
  const historical=mode==='historical';
  const validDate=typeof issuedOn==='string'&&/^\d{4}-\d{2}-\d{2}$/u.test(issuedOn)&&
   Number.isFinite(Date.parse(issuedOn))&&new Date(issuedOn).toISOString().slice(0,10)===issuedOn;
  if(!validDate||!requestId||mode!==undefined&&!historical)return json(400,{ok:false,error:'Enter an actual date of issue.'});
  const respond=replayed=>({ok:true,tenant_id:t,invoice:saved,document:invoiceDocument(t),replayed});
  const prior=issueAttempts.get(requestId);
  if(prior){
   if(prior.id!==saved.id||prior.tenant!==t||prior.issuedOn!==issuedOn||prior.expectedUpdatedAt!==expectedUpdatedAt||prior.mode!==mode)return json(409,{ok:false});
   return json(200,respond(true));
  }
  const eligible=historical?['sent','paid'].includes(saved.status):saved.status==='draft';
  if(!eligible||saved.issuedOn||saved.updatedAt!==expectedUpdatedAt)return json(409,{ok:false,error:'The invoice changed. Refresh and check the saved invoice.'});
  Object.assign(saved,{status:historical?saved.status:'sent',issuedOn,updatedAt:new Date(Date.parse(saved.updatedAt)+1000).toISOString()});
  issueAttempts.set(requestId,{id:saved.id,tenant:t,issuedOn,expectedUpdatedAt,mode});
  invoiceVersion++;
  if(loseIssueResponse){loseIssueResponse=false;return json(503,{ok:false});}
  if(holdIssue){
   holdIssue=false;
   releaseIssue=()=>{if(!res.destroyed)json(200,respond(false));};
   return;
  }
  return json(200,respond(false));
 }
 const voidRoute=/^\/api\/invoices\/([^/]+)\/void$/u.exec(u.pathname);
 if(voidRoute&&req.method==='POST'){
  const identity=/^Bearer synthetic-token-(.+)$/u.exec(req.headers.authorization||'')?.[1];
  const scoped=Boolean(t===tenant&&req.headers['x-phantomforce-business']===tenant&&
   identity&&identity!=='void-reader'&&req.headers['x-phantomforce-session']==='synthetic-'+identity);
  calls.at(-1).scopedVoidWrite=scoped;
  if(!scoped)return json(403,{ok:false,error:'Owner or admin access is required.'});
  const saved=invoices.find(row=>row.id===decodeURIComponent(voidRoute[1])&&row.tenantId===t);
  if(!saved)return json(404,{ok:false,error:'Saved invoice not found.'});
  const {voided_on:voidedOn,reason,expected_updated_at:updatedAt,request_id:key}=body;
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const validDate=typeof voidedOn==='string'&&/^\d{4}-\d{2}-\d{2}$/u.test(voidedOn)&&
   Number.isFinite(Date.parse(voidedOn))&&new Date(voidedOn).toISOString().slice(0,10)===voidedOn&&voidedOn<=today;
  if(!validDate||typeof reason!=='string'||!reason.trim()||!/^[0-9a-f-]{36}$/u.test(key||'')||!Number.isFinite(Date.parse(updatedAt))){
   return json(400,{ok:false,error:'Enter the actual void date and a reason.'});
  }
  const signature=JSON.stringify(body);
  const respond=(attempt,replayed)=>({ok:true,tenant_id:t,invoice:saved,document:invoiceDocument(t),appliedUpdatedAt:attempt.appliedUpdatedAt,replayed});
  const prior=voidAttempts.get(key);
  if(prior){
   if(prior.id!==saved.id||prior.signature!==signature)return json(409,{ok:false,error:'This request belongs to another void.'});
   return json(200,respond(prior,true));
  }
  if(saved.updatedAt!==updatedAt)return json(409,{ok:false,code:'INVOICE_VOID_STALE',error:'The saved invoice changed. Refresh the invoice.'});
  if(!['draft','sent'].includes(saved.status))return json(409,{ok:false,code:'INVOICE_VOID_STATUS_CONFLICT',error:'Only a saved draft or sent invoice can be voided.'});
  if(saved.issuedOn&&voidedOn<saved.issuedOn)return json(400,{ok:false,error:'Choose a void date on or after issuance.'});
  if(voidAuthorityUnavailable)return json(503,{ok:false,code:'INVOICE_VOID_AUTHORITY_UNAVAILABLE',error:'Saved payment records could not be verified.'});
  if(rows.some(row=>row.tenantId===t&&eligibleFixturePayment(row)&&row.currency===saved.currency&&row.invoiceMatch?.invoiceId===saved.id)){
   return json(409,{ok:false,code:'INVOICE_VOID_MATCHED_PAYMENTS',error:'Remove the matched payment before voiding the invoice.'});
  }
  Object.assign(saved,{status:'void',voidedOn,voidReason:reason,updatedAt:new Date(Date.parse(saved.updatedAt)+1000).toISOString()});
  const attempt={id:saved.id,signature,appliedUpdatedAt:saved.updatedAt};
  voidAttempts.set(key,attempt);
  invoiceVersion++;
  if(loseVoidResponse){loseVoidResponse=false;return json(503,{ok:false});}
  if(holdVoid){
   holdVoid=false;
   releaseVoid=()=>{if(!res.destroyed)json(200,respond(attempt,false));};
   return;
  }
  return json(200,respond(attempt,false));
 }
 const draftEditRoute=/^\/api\/invoices\/([^/]+)\/draft$/u.exec(u.pathname);
 if(draftEditRoute&&req.method==='PATCH'){
  if(t!==tenant||req.headers.authorization==='Bearer synthetic-token-edit-reader')return json(403,{ok:false});
  const id=draftEditRoute[1],saved=invoices.find(row=>row.id===id&&row.tenantId===t);
  if(!saved)return json(404,{ok:false});
  const {invoice:edit,expected_updated_at:expected,request_id:requestId}=body;
  const patchKeys=['clientName','clientCompany','clientEmail','clientAddress','issueDate','dueDate','currency','lineItems','taxRatePct','discountMinor','notes'].sort();
  if(!requestId||!edit||JSON.stringify(Object.keys(edit).sort())!==JSON.stringify(patchKeys))return json(400,{ok:false,error:'Only editable draft fields are allowed.'});
  const response=(attempt,replayed)=>({ok:true,tenant_id:t,invoice:saved,document:invoiceDocument(t),
   appliedUpdatedAt:attempt.appliedUpdatedAt,replayed,changed:attempt.changed});
  const original=draftEditAttempts.get(requestId);
  if(original){
   if(original.id!==id||original.tenant!==t||original.signature!==JSON.stringify(body))return json(409,{ok:false,code:'INVOICE_DRAFT_RETRY_CONFLICT',error:'The edit request changed.'});
   return json(200,response(original,true));
  }
  if(saved.status!=='draft'||saved.issuedOn)return json(409,{ok:false,code:'INVOICE_DRAFT_STATUS_CONFLICT',error:'Only an unissued saved draft can be edited.'});
  if(saved.updatedAt!==expected)return json(409,{ok:false,code:'INVOICE_DRAFT_STALE',error:'The invoice changed. Refresh it before editing.'});
  const samePrices=edit.taxRatePct===saved.taxRatePct&&edit.discountMinor===saved.discountMinor&&
   edit.lineItems.length===saved.lineItems.length&&edit.lineItems.every((row,index)=>
     row.quantity===saved.lineItems[index].quantity&&row.unitPriceMinor===saved.lineItems[index].unitPriceMinor);
  const lineItems=edit.lineItems.map((row,index)=>({...row,
   amountMinor:samePrices?saved.lineItems[index].amountMinor:Math.round(row.quantity*row.unitPriceMinor)}));
  const subtotalMinor=samePrices?saved.subtotalMinor:lineItems.reduce((sum,row)=>sum+row.amountMinor,0);
  const taxMinor=samePrices?saved.taxMinor:Math.round(subtotalMinor*edit.taxRatePct/100);
  const totalMinor=samePrices?saved.totalMinor:subtotalMinor+taxMinor-edit.discountMinor;
  const matches=rows.filter(row=>row.tenantId===t&&row.invoiceMatch?.invoiceId===id&&!row.voidedAt&&!row.testMode);
  if(matches.length&&edit.currency!==saved.currency)return json(409,{ok:false,code:'INVOICE_DRAFT_CURRENCY_CONFLICT',error:'Keep the currency of the matched payments.'});
  if(matches.length&&totalMinor<matches.reduce((sum,row)=>sum+row.amountMinor,0))return json(409,{ok:false,code:'INVOICE_DRAFT_MATCHED_TOTAL_CONFLICT',error:'The total cannot be lower than the matched payments.'});
  const appliedUpdatedAt=new Date(Date.parse(saved.updatedAt)+1000).toISOString();
  Object.assign(saved,edit,{lineItems,subtotalMinor,taxMinor,totalMinor,updatedAt:appliedUpdatedAt});
  const attempt={id,tenant:t,signature:JSON.stringify(body),appliedUpdatedAt,changed:true};
  draftEditAttempts.set(requestId,attempt);
  invoiceVersion++;
  if(loseDraftEditResponse){loseDraftEditResponse=false;return json(503,{ok:false});}
  if(holdDraftEdit){
   holdDraftEdit=false;
   releaseDraftEdit=()=>{if(!res.destroyed)json(200,response(attempt,false));};
   return;
  }
  return json(200,response(attempt,false));
 }
 const recordPaymentRoute=/^\/api\/invoices\/([^/]+)\/payments$/u.exec(u.pathname);
 if(recordPaymentRoute&&req.method==='POST'){
  if(t!==tenant||req.headers.authorization==='Bearer synthetic-token-record-payment-reader')return json(403,{ok:false});
  const saved=invoices.find(row=>row.id===recordPaymentRoute[1]&&row.tenantId===t);
  if(!saved)return json(404,{ok:false});
  const {amount_minor:amount,received_on:date,account,receipt_reference:reference,attachment,request_id:key,expected_updated_at:expected}=body;
  const fields=new Set(['tenant_id','expected_updated_at','request_id','amount_minor','received_on','account','receipt_reference','attachment']);
  if(Object.keys(body).some(field=>!fields.has(field))||!key||!Number.isSafeInteger(amount)||amount<=0||
    typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/u.test(date)||!Number.isFinite(Date.parse(date)))return json(400,{ok:false});
  const response=(attempt,replayed)=>({ok:true,tenant_id:t,transaction:attempt.transaction,document:documentFor(t),recorded:attempt.recorded,replayed});
  const previous=recordedPaymentAttempts.get(key);
  if(previous){
   if(previous.signature!==JSON.stringify(body)||previous.recorded.invoiceId!==saved.id)return json(409,{ok:false,error:'The recorded payment request changed.'});
   return json(200,response(previous,true));
  }
  const allocated=rows.filter(row=>eligibleFixturePayment(row)&&row.tenantId===t&&row.currency===saved.currency&&row.invoiceMatch?.invoiceId===saved.id)
   .reduce((sum,row)=>sum+row.amountMinor,0);
  if(saved.updatedAt!==expected||saved.status==='void'||saved.totalMinor-allocated<amount)return json(409,{ok:false,error:'The saved invoice or remaining balance changed.'});
  const transactionId=randomUUID(),matchId=randomUUID(),at=new Date().toISOString();
  const transaction=paymentRow(transactionId,'Payment for '+saved.number,{
   date,amountMinor:amount,currency:saved.currency,account:account||'Manual ledger',source:'manual',sourceReference:null,createdAt:at,createdBy:'synthetic',
   invoiceMatch:{id:matchId,invoiceId:saved.id,matchedAt:at,matchedBy:'synthetic'},
  });
  if(reference||attachment){
   transaction.receipt={id:randomUUID(),reference:reference||attachment.file_name,url:null,savedAt:at,savedBy:'synthetic'};
   if(attachment){
    const bytes=Buffer.from(attachment.content_base64,'base64');
    transaction.receipt.attachment={fileName:attachment.file_name,mediaType:attachment.media_type,byteLength:bytes.length,
     sha256:createHash('sha256').update(bytes).digest('hex')};
    receiptFiles.set(transactionId,bytes);
   }
  }
  rows.push(transaction);version++;
  const attempt={signature:JSON.stringify(body),recorded:{transactionId,invoiceId:saved.id,matchId},transaction};
  recordedPaymentAttempts.set(key,attempt);
  if(loseRecordedPaymentResponse){loseRecordedPaymentResponse=false;return json(503,{ok:false});}
  if(holdRecordedPayment){
   holdRecordedPayment=false;
   releaseRecordedPayment=()=>{if(!res.destroyed)json(200,response(attempt,false));};
   return;
  }
  return json(200,response(attempt,false));
 }
 if(u.pathname==='/api/invoices'){if(invoiceDenial){const denial=invoiceDenial;invoiceDenial=null;res.writeHead(denial.status,{'content-type':'text/html'});res.flushHeaders();if(denial.held)finish=()=>{if(!res.destroyed)res.end('<html>PRIVATE</html>');};else res.end('<html>PRIVATE</html>');return;}if(invoiceMode==='error')return json(503,{ok:false,error:'private_invoice_failure'});return json(200,{ok:true,tenant_id:t,...invoiceDocument(t),updatedAt:new Date().toISOString(),summary:{totalMinor:999999999,currency:'USD'}});}
 if(u.pathname==='/api/finance/ledger'){
  if(mode==='error'||(verifyPayments&&overdueLedgerMode==='error'))return json(503,{ok:false,error:'private_internal_failure'});
  const value={ok:true,tenant_id:t,document:documentFor(t),
   ...(verifyPayments&&overdueLedgerMode==='ready'?{payment_evidence_verified:true}:{})};
  if(hold){
   hold=null;
   res.writeHead(200,{'content-type':'application/json'});
   res.flushHeaders();
   finish=()=>{if(!res.destroyed)res.end(JSON.stringify(value));};
   return;
  }
  return json(200,value);
 }
 if(u.pathname==='/api/finance/transactions'){if(failWrite){failWrite=false;return json(503,{ok:false});}const prior=rows.find(r=>r.tenantId===t&&r.sourceReference===body.transaction.sourceReference);if(!prior){rows.push({...body.transaction,id:'transaction-'+(++version),tenantId:t,testMode:false,voidedAt:null,createdAt:new Date().toISOString(),reconciliationStatus:'unreconciled'});}return json(200,{ok:true,tenant_id:t,document:documentFor(t),duplicate:!!prior});}
 if(u.pathname==='/api/finance/import'){if(failWrite){failWrite=false;return json(503,{ok:false});}return json(200,{ok:true,tenant_id:t,document:documentFor(t),batch:{created:0,duplicates:body.transactions.length}});}
 const receiptRoute=/^\/api\/finance\/transactions\/([^/]+)\/receipt$/u.exec(u.pathname);
 if(receiptRoute&&req.method==='PATCH'){
  if(failWrite){failWrite=false;return json(503,{ok:false});}
  const row=rows.find(r=>r.tenantId===t&&r.id===receiptRoute[1]);
  if(!row)return json(404,{ok:false});
  if((row.receipt?.id??null)!==body.expected_receipt_id)return json(409,{ok:false,error:'The receipt changed.'});
  let attachment=row.receipt?.attachment;
  if(body.attachment===null){
   attachment=undefined;
   receiptFiles.delete(row.id);
  }else if(body.attachment){
   const file=body.attachment,bytes=Buffer.from(file.content_base64,'base64');
   attachment={fileName:file.file_name,mediaType:file.media_type,byteLength:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
   receiptFiles.set(row.id,bytes);
  }
  row.receipt={id:randomUUID(),reference:body.reference,url:body.url,savedAt:new Date().toISOString(),savedBy:'synthetic',
   ...(attachment?{attachment}:{})};
  version++;
  return json(200,{ok:true,tenant_id:t,receipt:row.receipt,document:documentFor(t)});
 }
 const receiptFileRoute=/^\/api\/finance\/transactions\/([^/]+)\/receipt\/file$/u.exec(u.pathname);
 if(receiptFileRoute&&req.method==='GET'){
  const id=decodeURIComponent(receiptFileRoute[1]),receiptId=u.searchParams.get('receipt_id');
  const authorized=/^Bearer synthetic-token-/u.test(req.headers.authorization||'')&&req.headers.authorization!=='Bearer synthetic-token-receipt-reader';
  receiptFileReads.push({id,tenant:t,receiptId,authorized});
  if(!authorized||t!==tenant)return json(403,{ok:false});
  const saved=rows.find(row=>row.tenantId===t&&row.id===id&&row.receipt?.id===receiptId)?.receipt?.attachment;
  const bytes=receiptFiles.get(id);
  if(!saved||!bytes)return json(404,{ok:false});
  const send=()=>{
   if(res.destroyed)return;
   res.writeHead(200,{'content-type':saved.mediaType,'content-length':bytes.length,'cache-control':'private, no-store',
    'x-content-type-options':'nosniff','content-disposition':`attachment; filename*=UTF-8''${encodeURIComponent(saved.fileName)}`});
   res.end(bytes);
  };
  if(holdReceiptFile){holdReceiptFile=false;releaseReceiptFile=send;}
  else send();
  return;
 }
 const paymentMatchRoute=/^\/api\/finance\/transactions\/([^/]+)\/invoice-match$/u.exec(u.pathname);
 if(paymentMatchRoute&&req.method==='PATCH'){
  if(t!==tenant||req.headers.authorization==='Bearer synthetic-token-payment-reader')return json(403,{ok:false});
  const row=rows.find(item=>item.tenantId===t&&item.id===paymentMatchRoute[1]);
  if(!eligibleFixturePayment(row))return json(404,{ok:false});
  const priorAttempt=matchAttempts.get(body.request_id);
  if(priorAttempt){
   if(priorAttempt.transactionId!==row.id||priorAttempt.invoiceId!==body.invoice_id||priorAttempt.expectedId!==body.expected_match_id)return json(409,{ok:false});
   return json(200,{ok:true,tenant_id:t,match:priorAttempt.match,replayed:true,document:documentFor(t)});
  }
  if(body.invoice_id!==null&&!eligibleFixtureInvoice(invoices.find(item=>item.tenantId===t&&item.id===body.invoice_id),row))return json(409,{ok:false});
  const prior=row.invoiceMatch??null;
  if((prior?.id??null)!==body.expected_match_id){
   if(!body.request_id&&(prior?.invoiceId??null)===body.invoice_id)return json(200,{ok:true,tenant_id:t,match:prior,replayed:true,document:documentFor(t)});
   return json(409,{ok:false,error:'The invoice match changed.'});
  }
  if((prior?.invoiceId??null)!==body.invoice_id){
   if(body.invoice_id===null)delete row.invoiceMatch;
   else row.invoiceMatch={id:randomUUID(),invoiceId:body.invoice_id,matchedAt:new Date().toISOString(),matchedBy:'synthetic'};
   version++;
  }
  const match=row.invoiceMatch??null;
  if(body.request_id)matchAttempts.set(body.request_id,{transactionId:row.id,invoiceId:body.invoice_id,expectedId:body.expected_match_id,match});
  const result={ok:true,tenant_id:t,match,replayed:false,document:documentFor(t)};
  if(loseMatchResponse){loseMatchResponse=false;return json(503,{ok:false});}
  if(holdMatch){
   holdMatch=false;
   releaseMatch=()=>{if(!res.destroyed)json(200,result);};
   return;
  }
  return json(200,result);
 }
 return json(503,{ok:false});
});await new Promise(r=>server.listen(0,'127.0.0.1',r));origin='http://127.0.0.1:'+server.address().port;
function connect(url){const socket=new WebSocket(url),pending=new Map();let seq=0;const opened=new Promise(r=>socket.addEventListener('open',r,{once:true}));socket.addEventListener('message',e=>{const m=JSON.parse(String(e.data));if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);if(m.method==='Fetch.requestPaused'){const e=m.params,allow=e.request.url.startsWith(origin+'/')||e.request.url==='about:blank'||e.request.url.startsWith('data:');if(!allow)blocked.push(e.request.url);void send(allow?'Fetch.continueRequest':'Fetch.failRequest',allow?{requestId:e.requestId}:{requestId:e.requestId,errorReason:'BlockedByClient'}).catch(error=>{if(error.message!=='Invalid InterceptionId.')errors.push(error.message);});}const p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}});async function send(method,params={}){await opened;return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>reject(Error('Owned fixture timeout')),20000);pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));});}return{send,close:()=>socket.close()};}
async function evaluate(expression){const r=await cdp.send('Runtime.evaluate',{expression:'{'+expression+'}',returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value;}
async function until(expression){for(let i=0;i<120;i++){if(await evaluate(expression).catch(()=>false))return;await pause(40);}throw Error('Did not settle: '+expression);}
const ready=()=>until("document.querySelector('.finance-authority')?.textContent==='Saved ledger loaded'");
const matchForm="document.querySelector('[data-finance-invoice-match-form]')";
const matchedAmounts=`(() => {
 const detail=document.querySelector('[data-saved-invoice="${targetInvoiceId}"]');
 return ['[data-invoice-matched-amount]','[data-invoice-balance]'].map(selector=>detail?.querySelector(selector)?.textContent ?? '');
})()`;
const editMatch=id=>evaluate(`document.querySelector('[data-act="invoice-match-edit"][data-id="${id}"]').click()`);
const removeMatch=id=>evaluate(`document.querySelector('[data-act="invoice-match-remove"][data-id="${id}"]').click()`);
async function pickInvoice(id){
 await evaluate(`const picker=${matchForm}.elements.invoiceId;picker.value=${JSON.stringify(id)};picker.dispatchEvent(new Event('change',{bubbles:true}));`);
}
async function submitMatch(){await evaluate(`${matchForm}.querySelector('button[type="submit"]').click()`);}
const issueForm="document.querySelector('[data-finance-invoice-issue-form]')";
const invoiceRow=id=>`document.querySelector('[data-saved-invoice="${id}"]')`;
const issueOpen=id=>`document.querySelector('[data-act="invoice-issue-open"][data-id="${id}"]')`;
const setIssuedOn=value=>evaluate(`const date=${issueForm}.elements.issuedOn;date.value=${JSON.stringify(value)};
   date.dispatchEvent(new Event('input',{bubbles:true}));date.dispatchEvent(new Event('change',{bubbles:true}));`);
const submitIssue=()=>evaluate(`${issueForm}.requestSubmit()`);
const invoiceStatusFilter="document.querySelector('[data-invoice-status]')";
const setInvoiceStatusFilter=value=>evaluate(`const status=${invoiceStatusFilter};status.value=${JSON.stringify(value)};
  status.dispatchEvent(new Event('change',{bubbles:true}));`);
const invoiceSearchFilter="document.querySelector('[data-invoice-search]')";
const setInvoiceSearchFilter=value=>evaluate(`const search=${invoiceSearchFilter};search.value=${JSON.stringify(value)};
  search.dispatchEvent(new Event('input',{bubbles:true}));`);
const receiptForm="document.querySelector('[data-finance-receipt-form]')";
const transactionReceiptButton=(action,id)=>`document.querySelector('[data-act="${action}"][data-id="${id}"]')`;
const receiptDownload=id=>`document.querySelector('[data-finance-receipt-download="${id}"]')`;
const invoiceReceiptDownload=id=>`document.querySelector('[data-invoice-payment-receipt-download="${id}"]')`;
const exportDialog="document.querySelector('[data-accounting-export-dialog]')";
const exportForm="document.querySelector('[data-accounting-export-form]')";
const exportButton="document.querySelector('[data-act=accounting-export]')";
const editDraftPanel="document.querySelector('[data-invoice-edit-mode]')";
const editDraftForm="document.querySelector('[data-invoice-edit-mode] [data-invoice-draft]')";
const invoiceEditAction=id=>`document.querySelector('[data-act="invoice-edit"][data-id="${id}"]')`;
const openInvoiceEdit=id=>evaluate(`${invoiceRow(id)}.open=true;${invoiceEditAction(id)}.click()`);
const setEditFields=fields=>evaluate(`const form=${editDraftForm};
  for(const [name,value] of Object.entries(${JSON.stringify(fields)})){
    const field=form.elements[name];field.value=value;field.dispatchEvent(new Event('input',{bubbles:true}));
  }`);
const saveInvoiceEdit=()=>evaluate(`${editDraftForm}.querySelector('[data-invoice-save]').click()`);
const recordPaymentForm="document.querySelector('[data-invoice-record-payment-form]')";
const recordPaymentAction=id=>`document.querySelector('[data-act="invoice-record-payment"][data-id="${id}"]')`;
const openRecordPayment=id=>evaluate(`${invoiceRow(id)}.open=true;${recordPaymentAction(id)}.click()`);
const setRecordPaymentFields=fields=>evaluate(`for(const [name,value] of Object.entries(${JSON.stringify(fields)})){
  const field=${recordPaymentForm}.elements[name];field.value=value;field.dispatchEvent(new Event('input',{bubbles:true}));
}`);
const expenseOpen="document.querySelector('[data-act=finance-expense-open]')";
const expenseForm="document.querySelector('[data-finance-expense-form]')";
const expenseSave=`${expenseForm}.querySelector('[data-finance-expense-save]')`;
const setExpenseFields=fields=>evaluate(`for(const [name,value] of Object.entries(${JSON.stringify(fields)})){
  const field=${expenseForm}.elements[name];field.value=value;
  field.dispatchEvent(new Event('input',{bubbles:true}));field.dispatchEvent(new Event('change',{bubbles:true}));
}`);
const projectLinkEditor="document.querySelector('[data-finance-expense-link-editor]')";
const projectLinkForm="document.querySelector('form[data-finance-expense-link-editor], [data-finance-expense-link-editor] form')";
const projectLinkOpen=id=>`document.querySelector('[data-act="finance-expense-link-open"][data-id="${id}"]')`;
const projectLinkSelect=`${projectLinkForm}.elements.projectId`;
const projectLinkSave=`${projectLinkForm}.querySelector('button[type="submit"]')`;
const projectLinkRemove=`${projectLinkEditor}.querySelector('[data-act="finance-expense-link-remove"]')`;
const expenseTx=id=>`document.querySelector('[data-finance-transaction="${id}"]')`;
const projectExpenseAnchor=id=>`${expenseTx(id)}?.querySelector('[data-expense-project-link]')`;
const selectFinanceFilter=value=>evaluate(`const filter=document.querySelector('[data-finance-filter]');
  filter.value=${JSON.stringify(value)};filter.dispatchEvent(new Event('change',{bubbles:true}));`);
const pickExpenseProject=id=>evaluate(`const picker=${projectLinkSelect};picker.value=${JSON.stringify(id)};
  picker.dispatchEvent(new Event('input',{bubbles:true}));picker.dispatchEvent(new Event('change',{bubbles:true}));`);
const searchInvoice=value=>evaluate(`const search=document.querySelector('[data-invoice-search]');
  search.value=${JSON.stringify(value)};search.dispatchEvent(new Event('input',{bubbles:true}));`);
const setExportRange=(from,through)=>evaluate(`
  for(const [name,value] of Object.entries(${JSON.stringify({from,through})})){
    const field=${exportForm}.elements[name];field.value=value;field.dispatchEvent(new Event('input',{bubbles:true}));
  }`);
function zipMembers(content){
 const bytes=Buffer.from(content,'base64'),members=new Map();
 let offset=0;
 while(bytes.readUInt32LE(offset)===0x04034b50){
  const method=bytes.readUInt16LE(offset+8),size=bytes.readUInt32LE(offset+18);
  const start=offset+30,nameLength=bytes.readUInt16LE(offset+26),extraLength=bytes.readUInt16LE(offset+28);
  const name=bytes.toString('utf8',start,start+nameLength),fileStart=start+nameLength+extraLength;
  const entry=bytes.subarray(fileStart,fileStart+size);
  assert.ok(!members.has(name)&&[0,8].includes(method),'Expected unique stored or deflated ZIP entries');
  members.set(name,method===8?inflateRawSync(entry):entry);
  offset=fileStart+size;
 }
 assert.equal(bytes.readUInt32LE(offset),0x02014b50,'ZIP includes a central directory after the member data');
 return members;
}
async function visit(width=390){await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});await cdp.send('Page.navigate',{url:origin+'/qa'});await until("!!document.querySelector('.finance-shell')");}
async function screenshot(name,selector){
 check(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'),name+' fits width');
 const clip=selector?await evaluate(`(() => {
   const {x,y,width,height}=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
   return {x:x+scrollX,y:y+scrollY,width,height,scale:1};
 })()`):undefined;
 const shot=await cdp.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip});
 writeFileSync(path.join(artifacts,name+'.png'),Buffer.from(shot.data,'base64'));
}
async function submit(){await evaluate("const f=document.querySelector('[data-finance-form]');for(const[k,v]of Object.entries({description:'Exact draft & equipment',amount:'123.45',account:'Production account'})){f.elements[k].value=v;f.elements[k].dispatchEvent(new Event('input',{bubbles:true}));}f.requestSubmit()");}
try{
 const profile=path.join(artifacts,'browser-profile');mkdirSync(profile);browser=spawn(chromePath,['--headless=new','--remote-debugging-port=0','--remote-allow-origins=*','--user-data-dir='+profile,'--disable-gpu','--disable-extensions','--disable-background-networking','--disable-component-update','--no-first-run','--no-default-browser-check','about:blank'],{windowsHide:true,stdio:'ignore'});const portFile=path.join(profile,'DevToolsActivePort');for(let i=0;i<100&&!existsSync(portFile);i++)await pause(80);assert.ok(existsSync(portFile));const debug='http://127.0.0.1:'+readFileSync(portFile,'utf8').split('\n')[0],target=await fetch(debug+'/json/new?about:blank',{method:'PUT'}).then(r=>r.json());cdp=connect(target.webSocketDebuggerUrl);await cdp.send('Page.enable');await cdp.send('Runtime.enable');await cdp.send('Fetch.enable',{patterns:[{urlPattern:'*'}]});
 for(const width of[390,1440]){mode='error';await visit(width);await until("document.querySelector('[data-act=finance-refresh]').textContent==='Retry saved ledger'");check(await evaluate("[...document.querySelectorAll('.finance-stats b')].slice(0,3).every(e=>e.textContent==='—')&&!document.querySelector('.finance-table').textContent.includes('No transactions in this currency')&&document.querySelector('[data-finance-form] button').disabled&&document.querySelector('[data-finance-import]').disabled&&document.querySelector('[data-act=export]').disabled"),'Unavailable ledger never claims zero or enables mutations');await screenshot('unavailable-'+width);}
 mode='ready';await evaluate("document.querySelector('[data-act=finance-refresh]').click()");await ready();check(await evaluate("[...document.querySelectorAll('.finance-stats b')].slice(0,3).every(e=>e.textContent==='$0.00')&&!document.querySelector('[data-finance-form] button').disabled&&document.querySelector('.finance-table').textContent.includes('No transactions in this currency')"),'Only a verified empty server ledger displays zero');check(await evaluate("[...document.querySelectorAll('[data-act=connector]')].every(e=>e.disabled)&&document.body.textContent.includes('Setup required')"),'Configured manual ledger does not invent bank sign-in readiness');
 await evaluate("const f=document.querySelector('[data-finance-form]');f.elements.description.value='Unsaved production draft';f.elements.description.dispatchEvent(new Event('input',{bubbles:true}))");hold=true;await evaluate("document.querySelector('[data-act=finance-refresh]').click()");await until("document.querySelector('.finance-authority').textContent==='Checking saved ledger'");check(await evaluate("[...document.querySelectorAll('.finance-stats b')].slice(0,3).every(e=>e.textContent==='—')&&document.querySelector('[name=description]').value==='Unsaved production draft'&&document.querySelector('[data-finance-form] button').disabled"),'Loading invalidates totals and preserves exact manual draft');finish();finish=null;await ready();
 failWrite=true;await submit();await until("document.querySelector('[data-act=finance-refresh]').textContent==='Retry saved ledger'");const original=calls.filter(c=>c.path==='/api/finance/transactions').at(-1).body;check(await evaluate("document.querySelector('[name=description]').value==='Exact draft & equipment'&&document.querySelector('[name=amount]').value==='123.45'&&document.querySelector('[data-finance-form] button').disabled"),'Unconfirmed manual write keeps exact draft and requires a read');await evaluate("document.querySelector('[data-act=finance-refresh]').click()");await ready();await evaluate("document.querySelector('[data-finance-form]').requestSubmit()");await until("document.querySelector('.finance-stats b').textContent==='$123.45'");check(JSON.stringify(calls.filter(c=>c.path==='/api/finance/transactions').at(-1).body)===JSON.stringify(original),'Explicit retry reuses exact original sourceReference and amounts');check(await evaluate("document.querySelector('[name=description]').value===''&&document.querySelector('.finance-table').textContent.includes('Exact draft & equipment')"),'Acknowledged transaction clears draft and shows saved source');await screenshot('saved-ledger-1440');
 failWrite=true;await evaluate("const input=document.querySelector('[data-finance-import]'),dt=new DataTransfer();dt.items.add(new File(['date,description,amount,account\\n2026-12-07,CSV expense,-25.00,Production'],'reviewed.csv',{type:'text/csv'}));input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}))");await until("!!document.querySelector('[data-act=finance-retry-import]')&&document.querySelector('[data-act=finance-refresh]').textContent==='Retry saved ledger'");const imported=calls.filter(c=>c.path==='/api/finance/import').at(-1).body;await evaluate("document.querySelector('[data-act=finance-refresh]').click()");await ready();await evaluate("document.querySelector('[data-act=finance-retry-import]').click()");await until("!document.querySelector('[data-act=finance-retry-import]')");check(JSON.stringify(calls.filter(c=>c.path==='/api/finance/import').at(-1).body)===JSON.stringify(imported),'CSV retry preserves reviewed original rows and deterministic content key');
 const rowCount=rows.length, cashWrites=calls.filter(call=>call.path==='/api/finance/transactions').length;
 await evaluate("document.querySelector('[data-act=receipt-edit]').click()");
 check(await evaluate("document.activeElement.name==='reference' && !!document.querySelector('[data-finance-receipts]')"),'Add receipt opens the scoped ledger editor and focuses its reference field');
 failWrite=true;
 await evaluate("const f=document.querySelector('[data-finance-receipt-form]');f.elements.reference.value='Studio receipt 42';f.elements.url.value='https://example.invalid/receipt/42';f.requestSubmit()");
 await until("!!document.querySelector('[data-finance-receipt-form] [role=alert]')");
 check(await evaluate("document.querySelector('[name=reference]').value==='Studio receipt 42'"),'A failed receipt save retains the exact reference for retry');
 await evaluate("document.querySelector('[data-finance-receipt-form]').requestSubmit()");
 await until("document.querySelector('[data-finance-receipt-reference]')?.textContent.includes('Studio receipt 42')");
 check(rows.length===rowCount&&calls.filter(call=>call.path==='/api/finance/transactions').length===cashWrites&&calls.at(-1).method==='PATCH','Receipt save uses only the evidence endpoint, with no added ledger or payment write');
 await evaluate("const s=document.querySelector('[data-finance-filter]');s.value='missing-receipt';s.dispatchEvent(new Event('change'))");
 check(await evaluate("!document.querySelector('[data-finance-receipt-reference]')&&document.querySelector('[data-finance-receipts]').textContent.includes('No entries missing a receipt')"),'Missing receipt filter excludes a saved reference');
 await evaluate("const s=document.querySelector('[data-finance-filter]');s.value='with-receipt';s.dispatchEvent(new Event('change'))");
 check(await evaluate("document.querySelector('[data-finance-receipts] a[target=_blank]')?.href==='https://example.invalid/receipt/42'"),'With receipt filter exposes the exact HTTPS proof link');
 await visit();await ready();
 check(await evaluate("document.querySelector('[data-finance-receipt-reference]')?.textContent.includes('Studio receipt 42')"),'Reload checks the saved receipt reference');
 await screenshot('saved-receipt-390');
 await evaluate("qa.role='member';qa.identity='reader';qa.mount()");await ready();const before=calls.length;await evaluate("document.querySelector('[data-finance-form]').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));document.querySelector('[data-act=connector]').dispatchEvent(new Event('click',{bubbles:true}));document.querySelector('[data-finance-import]').dispatchEvent(new Event('change',{bubbles:true}))");await pause(30);check(calls.length===before&&await evaluate("document.querySelector('[data-finance-form] button').disabled&&!document.querySelector('[data-act=receipt-edit]')"),'Read-only role rejects direct mutation events before HTTP and has no receipt editor');
 await evaluate("qa.role='owner';qa.identity='A2';qa.mount()");await ready();hold=true;await evaluate("document.querySelector('[data-act=finance-refresh]').click()");for(let i=0;i<100&&!finish;i++)await pause(20);await evaluate("qa.tenant='other-synthetic-business';qa.identity='B';qa.mount()");await ready();finish();finish=null;await pause(50);check(await evaluate("document.querySelector('.finance-stats b').textContent==='$0.00'&&!document.querySelector('.finance-table').textContent.includes('Exact draft & equipment')"),'Late A read cannot populate B totals or private rows');
 mode='error';invoices=[invoice(0),invoice(1,'EUR')];for(const width of[390,1440]){await visit(width);await until("document.querySelectorAll('[data-saved-invoice]').length===2");check(await evaluate("document.querySelector('[data-saved-invoices]').textContent.includes('USD')&&document.querySelector('[data-saved-invoices]').textContent.includes('EUR')&&document.querySelector('[data-saved-invoices]').textContent.includes('Paid · recorded')&&!document.querySelector('[data-saved-invoices]').textContent.includes('999999999')"),'Saved invoices load independently of unavailable ledger without mixed-currency summary claims');await evaluate("document.querySelector('[data-saved-invoice]').open=true");check(await evaluate("document.querySelector('[data-saved-invoice]').textContent.includes('Original invoice terms')&&!document.querySelector('[data-saved-invoice] img')"),'Original invoice items, notes and client detail are escaped and recoverable');await screenshot('saved-invoices-'+width);}
 invoiceMode='error';await evaluate("document.querySelector('[data-act=invoice-refresh]').click()");await until("document.querySelector('[data-saved-invoices] [role=alert]')");check(await evaluate("!document.querySelector('[data-saved-invoice]')&&!document.querySelector('[data-saved-invoices]').textContent.includes('No saved invoices yet')&&!document.body.textContent.includes('private_invoice_failure')"),'Unavailable invoice read clears stale list and never claims verified empty');invoiceMode='ready';mode='ready';invoices=Array.from({length:21},(_,index)=>invoice(index));await visit();await ready();await until("document.querySelectorAll('[data-saved-invoice]').length===20");const beforePage=calls.length;await evaluate("document.querySelector('[data-act=invoice-older]').click()");check(await evaluate("document.querySelectorAll('[data-saved-invoice]').length===1&&document.querySelector('[data-saved-invoices]').textContent.includes('21–21 of 21')")&&calls.length===beforePage,'All saved invoices remain reachable via honest client pagination without extra HTTP');await evaluate("document.querySelector('[data-act=invoice-newer]').click()");check(await evaluate("document.querySelectorAll('[data-saved-invoice]').length===20"),'Invoice paging returns to exact first loaded page');
 for(const status of[401,403]){invoices=[invoice(0)];await visit();await ready();await until("!!document.querySelector('[data-saved-invoice]')");await evaluate("const input=document.querySelector('[name=description]');input.value='PRIVATE_LOCAL_DRAFT';input.dispatchEvent(new Event('input',{bubbles:true}))");invoiceDenial={status,held:status===403};await evaluate("document.querySelector('[data-act=invoice-refresh]').click()");await until("!document.querySelector('[data-saved-invoice]')&&[...document.querySelectorAll('.finance-stats b')].slice(0,3).every(e=>e.textContent==='—')");check(await evaluate("!document.body.textContent.includes('Synthetic invoice client')&&!document.querySelector('.finance-table').textContent.includes('Exact draft & equipment')&&document.querySelector('[name=description]').value===''&&document.querySelector('[data-finance-form] button').disabled"),'Current invoice '+status+' purges private invoices, ledger display and drafts before HTML/held body');if(finish){finish();finish=null;}}
 await visit();await ready();await until("!!document.querySelector('[data-saved-invoice]')");await evaluate("qa.realFetch=window.fetch.bind(window);qa.once=true;window.fetch=(url,init)=>{if(qa.once&&String(url).startsWith('/api/invoices')){qa.once=false;return new Promise(resolve=>qa.release=()=>resolve(new Response('<html>Denied</html>',{status:403})));}return qa.realFetch(url,init)};document.querySelector('[data-act=invoice-refresh]').click()");await until("typeof qa.release==='function'");invoices.push({...invoice(99),tenantId:'other-synthetic-business'});await evaluate("qa.tenant='other-synthetic-business';qa.identity='B-final';qa.mount()");await ready();await until("document.querySelector('[data-saved-invoices]').textContent.includes('Synthetic invoice client 99')");await evaluate("qa.release()");await pause(50);check(await evaluate("document.querySelector('[data-saved-invoices]').textContent.includes('Synthetic invoice client 99')&&document.querySelector('.finance-authority').textContent==='Saved ledger loaded'"),'Old A invoice denial cannot clear B current invoices or authority');
 await visit();await ready();await until("!!document.querySelector('[data-act=invoice-compose]')");
 const priorLedgerWrites=calls.filter(call=>call.method!=='GET'&&call.path.startsWith('/api/finance/')).length;
 await evaluate("document.querySelector('[data-act=invoice-compose]').click()");
 await until("!!document.querySelector('[data-invoice-composer-slot] form')");
 await evaluate(`const form=document.querySelector('[data-invoice-composer-slot] form');
   form.elements.namedItem('clientName').value='QA Baseball Club';
   form.elements.namedItem('clientCompany').value='QA Athletics';
   form.querySelector('[name="description"]').value='Event coverage';
   form.querySelector('[name="unitPrice"]').value='200.00';
   for(const input of form.querySelectorAll('input')) input.dispatchEvent(new Event('input',{bubbles:true}));`);
 check(await evaluate("document.querySelector('[data-invoice-composer-slot] form').getBoundingClientRect().right<=innerWidth"),'Invoice editor fits the mobile workspace');
 await screenshot('invoice-draft-form-390');
 loseInvoiceResponse=true;
 await evaluate("document.querySelector('[data-invoice-composer-slot] form').requestSubmit()");
 await until("document.querySelector('[data-invoice-composer-slot]').textContent.includes('Retry original draft')");
 check(await evaluate(`const form=document.querySelector('[data-invoice-composer-slot] form');
   form.elements.namedItem('clientName').matches(':disabled') && form.elements.namedItem('clientName').value==='QA Baseball Club'`),'An ambiguous write retains the original data and locks it for the exact retry');
 await evaluate("document.querySelector('[data-invoice-composer-slot] form button[type=submit]').click()");
 await until("document.querySelector('[data-saved-invoice=invoice-42]')?.open");
 const invoiceWrites=calls.filter(c=>c.path==='/api/invoices'&&c.method==='POST');
 check(invoiceAttempts.size===1&&invoiceWrites.length===2&&JSON.stringify(invoiceWrites[0].body)===JSON.stringify(invoiceWrites[1].body),'Both saves use the same idempotency key and invoice payload and one invoice is saved');
 check(await evaluate("document.querySelector('[data-saved-invoice=invoice-42]').textContent.includes('QA Athletics')&&document.activeElement.closest('[data-saved-invoice=invoice-42]')&&!!document.querySelector('[data-saved-invoice=invoice-42] [data-act=invoice-print]')"),'Verified retry shows and focuses the saved invoice including its company and print action');
 check(calls.filter(call=>call.method!=='GET'&&call.path.startsWith('/api/finance/')).length===priorLedgerWrites&&calls.filter(call=>call.method!=='GET'&&call.path.startsWith('/api/invoices')).every(call=>call.path==='/api/invoices'),'Invoice draft sends no status, ledger, or payment change');
 await screenshot('invoice-draft-saved-390');
 await evaluate(`const search=document.querySelector('[data-invoice-search]');search.value='QA Athletics';search.dispatchEvent(new Event('input',{bubbles:true}));`);
 check(await evaluate("document.querySelectorAll('[data-saved-invoice]').length===1&&!!document.querySelector('[data-saved-invoice=invoice-42]')&&document.activeElement.matches('[data-invoice-search]')"),'Company search isolates the saved invoice and keeps keyboard focus');

 const proof={id:randomUUID(),reference:'Existing payment receipt',url:'https://example.invalid/receipt/matching',savedAt:'2026-12-07T17:00:00Z',savedBy:'synthetic'};
 const payment=paymentRow(paymentId,'Client paid first installment',{receipt:proof});
 const secondPayment=paymentRow(secondPaymentId,'Client paid second installment',{amountMinor:3000});
 rows.push(payment,secondPayment,
   paymentRow('synthetic-transfer','A bank transfer',{category:'Transfer'}),
   paymentRow('synthetic-loan','A loan deposit',{category:'Loan'}),
   paymentRow('synthetic-negative','Client refund',{amountMinor:-1000}),
   paymentRow('synthetic-test','Test payment',{testMode:true}),
   paymentRow('synthetic-void','Voided payment',{voidedAt:'2026-12-08T17:00:00Z'}));
 version++;
 const targetInvoice={...invoice(90),id:targetInvoiceId,status:'sent'};
 const smallInvoice=invoice(93);
 invoices.push(targetInvoice,
   {...invoice(91,'EUR'),id:foreignInvoiceId,status:'sent'},
   {...invoice(92),id:voidInvoiceId,status:'void'},
   {...smallInvoice,id:smallInvoiceId,subtotalMinor:2000,totalMinor:2000,lineItems:[{...smallInvoice.lineItems[0],amountMinor:2000,unitPriceMinor:2000}]});
 await visit(390);await ready();
 await until(`!!document.querySelector('[data-act="invoice-match-edit"][data-id="${paymentId}"]')`);
 const eligiblePaymentIds=await evaluate("[...document.querySelectorAll('[data-act=invoice-match-edit]')].map(button=>button.dataset.id).sort()");
 check(eligiblePaymentIds.length===2&&eligiblePaymentIds[0]===paymentId&&eligiblePaymentIds[1]===secondPaymentId,
   'Only eligible saved customer income shows Match invoice. Transfers, loans, refunds, void rows, and test rows cannot be linked');
 await editMatch(paymentId);
 check(await evaluate(`(() => {const picker=${matchForm}?.elements.invoiceId;return document.activeElement===picker&&
   [...picker.options].some(option=>option.value==='${targetInvoiceId}')&&
   [...picker.options].every(option=>!${JSON.stringify([foreignInvoiceId,voidInvoiceId,smallInvoiceId])}.includes(option.value));})()`),
   'Match editor focuses its invoice selector and omits other currency, void, and insufficient balance invoices');
 await pickInvoice(targetInvoiceId);
 const matchStart=calls.length,unmatchedRowCount=rows.length,beforeVersion=version;
 loseMatchResponse=true;
 await submitMatch();
 await until(`!!${matchForm}?.querySelector('[role=alert]')`);
 const committedMatchId=payment.invoiceMatch?.id;
 check(Boolean(committedMatchId)&&version===beforeVersion+1&&await evaluate(`${matchForm}?.elements.invoiceId.value==='${targetInvoiceId}'`),
   'An ambiguous match response retains the selected invoice while exactly one saved association exists');
 await submitMatch();
 await until(`${matchedAmounts}[0].includes('$45.00')&&${matchedAmounts}[1].includes('$78.45')`);
 const matchRequestId=mutableCalls(matchStart)[0]?.body.request_id;
 const expectedMatch={tenant_id:tenant,invoice_id:targetInvoiceId,expected_match_id:null,request_id:matchRequestId};
 check(JSON.stringify(mutableCalls(matchStart))===JSON.stringify([
   {path:matchPath(paymentId),method:'PATCH',tenant,body:expectedMatch},
   {path:matchPath(paymentId),method:'PATCH',tenant,body:expectedMatch},
 ])&&matchAttempts.has(matchRequestId)&&rows.length===unmatchedRowCount&&version===beforeVersion+1&&payment.invoiceMatch.id===committedMatchId&&targetInvoice.status==='sent',
   'Both attempts replay the same CAS once and never add cash, an invoice, or change invoice status');
 check(await evaluate(`[...document.querySelectorAll('[data-finance-invoice-match-reference]')].some(ref=>ref.textContent.includes('${targetInvoice.number}'))&&
   [...document.querySelectorAll('[data-finance-receipt-reference]')].some(ref=>ref.textContent.includes('Existing payment receipt'))`)&&payment.receipt===proof,
   'The payment row shows its linked invoice and keeps the existing receipt');
 await visit(390);await ready();
 await until(`${matchedAmounts}[0].includes('$45.00')&&${matchedAmounts}[1].includes('$78.45')`);
 check(await evaluate("document.querySelector('.finance-stats .stat:last-child b').textContent==='$78.45'"),
   'Reload verifies the saved amount and remaining open balance');
 check(await evaluate("[...document.querySelectorAll('.finance-row')].every(row=>row.scrollWidth<=row.clientWidth+1)"),
   'Payment and reconciliation labels do not overflow their mobile ledger rows');
 await screenshot('payment-matched-390');

 const newerMatchId=randomUUID();
 payment.invoiceMatch={...payment.invoiceMatch,id:newerMatchId};
 version++;
 const unlinkStart=calls.length;
 await removeMatch(paymentId);
 await until("!!document.querySelector('.invoice-match-control [role=alert]')");
 const staleUnlink=mutableCalls(unlinkStart)[0]?.body;
 check(payment.invoiceMatch.id===newerMatchId&&staleUnlink.expected_match_id===committedMatchId&&!!staleUnlink.request_id,
   'Unmatch uses the displayed association ID and cannot remove a concurrent match revision');
 loseMatchResponse=true;
 await removeMatch(paymentId);
 await until("document.querySelector('.invoice-match-control [role=alert]')?.textContent.includes('original request')");
 const currentUnlink=mutableCalls(unlinkStart)[1]?.body;
 check(!payment.invoiceMatch&&!!currentUnlink.request_id,'The fixture saved the removal before its response was lost');
 await evaluate("document.querySelector('[data-act=finance-refresh]').click()");
 const retrySelector='[data-act=invoice-match-retry][data-id="'+paymentId+'"]';
 await until("!!document.querySelector("+JSON.stringify(retrySelector)+")");
 await evaluate("document.querySelector("+JSON.stringify(retrySelector)+").click()");
 await until(`${matchedAmounts}[0].includes('$0.00')&&${matchedAmounts}[1].includes('$123.45')`);
 await until("!document.querySelector('[data-act=invoice-match-retry]')");
 check(mutableCalls(unlinkStart).length===3&&JSON.stringify(mutableCalls(unlinkStart)[2].body)===JSON.stringify(currentUnlink)&&
   currentUnlink.tenant_id===tenant&&currentUnlink.invoice_id===null&&currentUnlink.expected_match_id===newerMatchId&&
   matchAttempts.has(currentUnlink.request_id)&&currentUnlink.request_id!==staleUnlink.request_id&&
   payment.invoiceMatch===undefined&&payment.receipt===proof&&rows.length===unmatchedRowCount,
   'After refresh, retrying the original removal confirms the resulting balance and preserves the receipt and ledger amount');

 await editMatch(secondPaymentId);
 await pickInvoice(targetInvoiceId);
 await evaluate(`qa.discardedMatchForm=${matchForm}`);
 const switchStart=calls.length;
 holdMatch=true;
 await submitMatch();
 for(let i=0;i<100&&!releaseMatch;i++)await pause(20);
 check(typeof releaseMatch==='function','Fixture held a completed match response pending a workspace switch');
 await evaluate(`qa.tenant='${otherTenant}';qa.identity='other-payment-owner';qa.mount()`);await ready();
 await until("document.querySelector('[data-saved-invoices]').textContent.includes('Synthetic invoice client 99')");
 releaseMatch();releaseMatch=null;
 await evaluate("qa.discardedMatchForm.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));");
 await pause(100);
 check(await evaluate(`!${matchForm}&&!document.querySelector('[data-saved-invoices]').textContent.includes('${targetInvoice.number}')&&
    !document.querySelector('.finance-table').textContent.includes('Client paid second installment')`)&&
    mutableCalls(switchStart).length===1&&mutableCalls(switchStart)[0].tenant===tenant&&secondPayment.invoiceMatch?.invoiceId===targetInvoiceId,
   'Late ChicagoShots response and stale submit cannot surface its ledger, open a draft, or write in another workspace');
 await evaluate(`qa.tenant='${tenant}';qa.role='member';qa.identity='payment-reader';qa.mount()`);await ready();
 await until(`${matchedAmounts}[0].includes('$30.00')&&${matchedAmounts}[1].includes('$93.45')`);
 check(await evaluate("!document.querySelector('[data-act=invoice-match-edit], [data-act=invoice-match-remove], [data-finance-invoice-match-form]')")&&mutableCalls(switchStart).length===1,
   'Read-only access can see the recorded match and balance without controls or requests that change it');

 const issuedId='invoice-42',secondIssueId='invoice-95',issuedOn='2026-12-11';
 const issuedInvoice=invoices.find(row=>row.tenantId===tenant&&row.id===issuedId);
 const secondIssueInvoice=invoice(95);
 invoices.push(secondIssueInvoice);
 invoiceVersion++;
 const beforeIssue=structuredClone(issuedInvoice);
 const beforeLedger=JSON.stringify(documentFor(tenant).transactions);
 const beforeLedgerVersion=version, beforeIssuedVersion=invoiceVersion, beforeInvoiceCount=invoices.length;
 await evaluate("qa.role='owner';qa.identity='issue-owner';qa.mount()");await ready();
 await until(`!!${issueOpen(issuedId)}`);
 const beforeIssueFilters=calls.length;
 await setInvoiceStatusFilter('draft');
 check(await evaluate(`${invoiceStatusFilter}.value==='draft'&&!!${invoiceRow(issuedId)}&&
   !!${invoiceRow(secondIssueId)}&&!${invoiceRow(targetInvoiceId)}&&document.activeElement===${invoiceStatusFilter}`),
   'Draft status filters saved invoices and keeps the status control focused');
 await setInvoiceSearchFilter('QA Athletics');
 check(await evaluate(`${invoiceStatusFilter}.value==='draft'&&${invoiceSearchFilter}.value==='QA Athletics'&&
   !!${invoiceRow(issuedId)}&&document.querySelectorAll('[data-saved-invoice]').length===1`)&&calls.length===beforeIssueFilters,
   'Searching by company combines with Draft status without another request');
 const openReceivables="document.querySelector('.finance-stats .stat:last-child b').textContent";
 check(await evaluate(`${openReceivables}==='$93.45'&&
   ${invoiceRow(issuedId)}.querySelector('summary').textContent.includes('Draft')&&
   !${invoiceRow(issuedId)}.querySelector('[data-invoice-issued-on]')`),
   'A saved draft does not enter open receivables before its issue is recorded');
 await evaluate(`${invoiceRow(issuedId)}.open=true;${issueOpen(issuedId)}.click()`);
 await until(`!!${issueForm}`);
 check(await evaluate(`(() => {const date=${issueForm}.elements.issuedOn;
   return document.activeElement===date&&date.value===date.max&&/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u.test(date.max);})()`),
   'Record issued focuses an editable date and defaults to the current allowed day');
 const issueStart=calls.length;
 await setIssuedOn('9999-12-31');await submitIssue();await pause(80);
 check(mutableCalls(issueStart).length===0&&await evaluate(`${issueForm}.elements.issuedOn.value==='9999-12-31'&&
   !${issueForm}.elements.issuedOn.validity.valid`),
   'Invalid future issue date stays visible and cannot send a write');
 await setIssuedOn(issuedOn);
 loseIssueResponse=true;
 await submitIssue();
 await until(`!!${issueForm}?.querySelector('[role=alert]')`);
 check(issuedInvoice.status==='sent'&&issuedInvoice.issuedOn===issuedOn&&invoiceVersion===beforeIssuedVersion+1&&
   await evaluate(`${issueForm}.elements.issuedOn.value==='${issuedOn}'&&${issueForm}.elements.issuedOn.matches(':disabled')`),
   'A lost issue response leaves the exact typed date visible and locked for safe replay');
 await evaluate("document.querySelector('[data-act=invoice-refresh]').click()");
 await until(`${invoiceRow(issuedId)}?.querySelector('[data-invoice-issued-on]')?.getAttribute('datetime')==='${issuedOn}'`);
 await until("!!document.querySelector('[data-act=invoice-issue-retry]')");
 check(await evaluate(`${invoiceStatusFilter}.value==='draft'&&
   !!${invoiceRow(issuedId)}.querySelector('[data-act=invoice-issue-retry]')`),
   'The refreshed Draft view keeps the unresolved issue attempt reachable after the server records it');
 await evaluate("document.querySelector('[data-act=invoice-issue-retry]').click()");
 await until(`document.querySelector('[data-saved-invoices] [role=status]')?.textContent.includes('Issue date recorded')`);
 check(await evaluate(`!${invoiceRow(issuedId)}&&${invoiceStatusFilter}.value==='draft'&&
   document.activeElement===${invoiceStatusFilter}&&${invoiceSearchFilter}.value==='QA Athletics'&&
   document.querySelector('[data-saved-invoices] [role=status]').textContent.includes(${JSON.stringify(issuedInvoice.number)})&&
   document.querySelector('[data-saved-invoices]').textContent.includes('No invoices match this search.')`),
   'A verified issue confirmation remains visible while the invoice leaves Draft and focus returns to the filter');
 await setInvoiceStatusFilter('sent');
 await until(`!!${invoiceRow(issuedId)}`);
 check(await evaluate(`${invoiceStatusFilter}.value==='sent'&&!${invoiceRow(secondIssueId)}&&
   ${invoiceRow(issuedId)}.querySelector('summary').textContent.includes('Issued · recorded')&&
   ${invoiceRow(issuedId)}.querySelector('[data-invoice-issued-on]').getAttribute('datetime')==='${issuedOn}'&&
   ${openReceivables}==='$293.45'`),
   'The verified Sent invoice shows its recorded issue date and the $200 increases open receivables');
 const issueWrites=mutableCalls(issueStart);
 const exactIssue=issueWrites[0]?.body;
 check(issueWrites.length===2&&issueWrites.every(call=>call.path===issuePath(issuedId)&&call.method==='POST'&&call.tenant===tenant)&&
   JSON.stringify(exactIssue)===JSON.stringify(issueWrites[1].body)&&issueAttempts.has(exactIssue.request_id)&&
   exactIssue.issued_on===issuedOn&&exactIssue.expected_updated_at===beforeIssue.updatedAt&&invoiceVersion===beforeIssuedVersion+1,
   'Issue and retry use the exact same scoped request ID, original revision, and date, committing once');
 const {status,issuedOn:recordedIssueDate,updatedAt,...protectedInvoice}=issuedInvoice;
 const {status:previousStatus,updatedAt:previousRevision,...expectedInvoice}=beforeIssue;
 check(status==='sent'&&previousStatus==='draft'&&recordedIssueDate===issuedOn&&updatedAt!==previousRevision&&
   JSON.stringify(protectedInvoice)===JSON.stringify(expectedInvoice)&&invoices.length===beforeInvoiceCount&&
   JSON.stringify(documentFor(tenant).transactions)===beforeLedger&&version===beforeLedgerVersion,
   'Recording issue changes only invoice status, recorded date and revision. Invoice terms, number and ledger are preserved');
 await screenshot('invoice-issued-390');
 await setInvoiceSearchFilter('');
 await setInvoiceStatusFilter('all');
 check(await evaluate(`${invoiceStatusFilter}.value==='all'&&!!${invoiceRow(issuedId)}&&!!${invoiceRow(secondIssueId)}`),
   'All statuses restores both the original issued invoice and the other saved draft');

 await evaluate("qa.role='member';qa.identity='payment-reader';qa.mount()");await ready();
 await until(`!!${invoiceRow(secondIssueId)}`);
 check(await evaluate(`!${issueOpen(secondIssueId)}&&!${issueForm}`)&&mutableCalls(issueStart).length===2,
   'Read-only members can view saved invoices with no Record issued action');
 await evaluate("qa.role='owner';qa.identity='issue-owner-return';qa.mount()");await ready();
 await until(`!!${issueOpen(secondIssueId)}`);
 await evaluate(`${invoiceRow(secondIssueId)}.open=true;${issueOpen(secondIssueId)}.click()`);
 await setIssuedOn(issuedOn);
 await evaluate(`qa.discardedIssueForm=${issueForm}`);
 const switchedIssueStart=calls.length;
 holdIssue=true;
 await submitIssue();
 for(let i=0;i<100&&!releaseIssue;i++)await pause(20);
 check(typeof releaseIssue==='function','Fixture holds the saved issue response until after switching businesses');
 await evaluate(`qa.tenant='${otherTenant}';qa.identity='issue-other-owner';qa.mount()`);await ready();
 await until("document.querySelector('[data-saved-invoices]').textContent.includes('Synthetic invoice client 99')");
 releaseIssue();releaseIssue=null;
 await evaluate("qa.discardedIssueForm.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));");
 await pause(100);
 check(await evaluate(`!${invoiceRow(secondIssueId)}&&!${issueForm}&&
   !document.querySelector('[data-act=invoice-issue-retry]')&&${openReceivables}==='$0.00'`)&&
   mutableCalls(switchedIssueStart).length===1&&mutableCalls(switchedIssueStart)[0].tenant===tenant&&
   mutableCalls(switchedIssueStart)[0].path===issuePath(secondIssueId),
   'The late issue response and stale form cannot populate another business or issue that invoice again');

 const receiptName='Studio deposit receipt.png',receiptMedia='image/png';
 const receiptContent='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
 const receiptBytes=Buffer.from(receiptContent,'base64');
 const receiptMetadata={fileName:receiptName,mediaType:receiptMedia,byteLength:receiptBytes.length,sha256:createHash('sha256').update(receiptBytes).digest('hex')};
 const receiptEdit=transactionReceiptButton('receipt-edit',secondPaymentId);
 const originalCash=secondPayment.amountMinor,originalMatch=secondPayment.invoiceMatch.id,originalNumber=invoices.length;
 await evaluate(`qa.tenant='${tenant}';qa.identity='receipt-owner';qa.mount()`);await ready();
 await until(`!!${receiptEdit}`);
 await evaluate(`${receiptEdit}.click()`);
 await until(`!!${receiptForm}?.querySelector('[data-finance-receipt-file-input]')`);
 const receiptWriteStart=calls.length;
 await evaluate(`const input=${receiptForm}.querySelector('[data-finance-receipt-file-input]');
   const bytes=Uint8Array.from(atob(${JSON.stringify(receiptContent)}),value=>value.charCodeAt(0));
   const transfer=new DataTransfer();
   transfer.items.add(new File([bytes],${JSON.stringify(receiptName)},{type:${JSON.stringify(receiptMedia)}}));
   input.files=transfer.files; input.dispatchEvent(new Event('change',{bubbles:true}));`);
 await until(`!${receiptForm}.querySelector('[type=submit]').disabled`);
 failWrite=true;
 await evaluate(`${receiptForm}.requestSubmit()`);
 await until(`!!${receiptForm}?.querySelector('[role=alert]')`);
 check(mutableCalls(receiptWriteStart).length===1&&
   await evaluate(`${receiptForm}.textContent.includes(${JSON.stringify(receiptName)})`),
   'A failed receipt upload keeps the originally chosen file available for retry');
 await evaluate(`${receiptForm}.requestSubmit()`);
 await until(`!!${receiptDownload(secondPaymentId)}`);
 const attachmentWrites=mutableCalls(receiptWriteStart);
 check(attachmentWrites.length===2&&attachmentWrites.every(call=>call.method==='PATCH'&&call.path===receiptPath(secondPaymentId)&&call.tenant===tenant)&&
   JSON.stringify(attachmentWrites[0].body)===JSON.stringify(attachmentWrites[1].body)&&
   attachmentWrites[1].body.reference===receiptName&&
   JSON.stringify(attachmentWrites[1].body.attachment)===JSON.stringify({file_name:receiptName,media_type:receiptMedia,content_base64:receiptContent})&&
   JSON.stringify(secondPayment.receipt?.attachment)===JSON.stringify(receiptMetadata)&&
   secondPayment.amountMinor===originalCash&&secondPayment.invoiceMatch.id===originalMatch&&invoices.length===originalNumber,
   'A file alone saves using its filename as the reference, replays identical file bytes, and leaves accounting values intact');

 const revisedReference='Second installment deposit proof',metadataEditStart=calls.length;
 await evaluate(`${receiptEdit}.click();const entry=${receiptForm}.elements.reference;
   entry.value=${JSON.stringify(revisedReference)};entry.dispatchEvent(new Event('input',{bubbles:true}));${receiptForm}.requestSubmit();`);
 await until(`!${receiptForm}`);
 const metadataEdit=mutableCalls(metadataEditStart);
 check(metadataEdit.length===1&&metadataEdit[0].body.reference===revisedReference&&!Object.hasOwn(metadataEdit[0].body,'attachment')&&
   JSON.stringify(secondPayment.receipt?.attachment)===JSON.stringify(receiptMetadata),
   'Editing only receipt text omits attachment and preserves the stored file');
 await visit();await ready();
 await until(`!!${receiptDownload(secondPaymentId)}`);
 await evaluate(`const anchorClick=HTMLAnchorElement.prototype.click,makeUrl=URL.createObjectURL.bind(URL);
   qa.receiptDownloads=[];qa.receiptPreviews=[];qa.receiptBlobs=new Map();
   URL.createObjectURL=blob=>{
     if(qa.failReceiptPreview) throw new DOMException('Synthetic local preview failure','NotSupportedError');
     const url=makeUrl(blob);qa.receiptBlobs.set(url,blob);return url;
   };
   HTMLAnchorElement.prototype.click=function(){
     const blob=qa.receiptBlobs.get(this.href);
     if(qa.captureReceiptPreview&&this.target==='_blank'){
       const preview={href:this.href,target:this.target,rel:this.rel,download:this.getAttribute('download'),type:blob?.type??null};
       if(!blob){qa.receiptPreviews.push(preview);return;}
       void blob.arrayBuffer().then(buffer=>qa.receiptPreviews.push({
         ...preview,content:btoa(String.fromCharCode(...new Uint8Array(buffer))),
       }));
       return;
     }
     if(!blob) return anchorClick.call(this);
     const name=this.download;
     void blob.arrayBuffer().then(buffer=>qa.receiptDownloads.push({
       name,type:blob.type,content:btoa(String.fromCharCode(...new Uint8Array(buffer))),
     }));
   };`);
 const downloadStart=calls.length,readStart=receiptFileReads.length,currentReceiptId=secondPayment.receipt.id;
 await evaluate(`${receiptDownload(secondPaymentId)}.click()`);
 await until("qa.receiptDownloads.length===1");
 await until(`!!${invoiceReceiptDownload(secondPaymentId)}`);
 await evaluate(`${invoiceRow(targetInvoiceId)}.open=true;${invoiceReceiptDownload(secondPaymentId)}.click()`);
 await until("qa.receiptDownloads.length===2");
 const expectedFile={name:receiptName,type:receiptMedia,content:receiptContent};
 check(JSON.stringify(await evaluate("qa.receiptDownloads"))===JSON.stringify([expectedFile,expectedFile])&&
   mutableCalls(downloadStart).length===0&&receiptFileReads.length===readStart+2&&
   receiptFileReads.slice(readStart).every(read=>read.id===secondPaymentId&&read.tenant===tenant&&read.receiptId===currentReceiptId&&read.authorized),
   'After reopening Accounting, transaction and matched invoice download identical bytes, MIME and name through authenticated receipt reads');
 await screenshot('invoice-receipt-file-390');

 holdReceiptFile=true;
 await evaluate(`qa.oldReceiptDownload=${receiptDownload(secondPaymentId)};qa.oldReceiptDownload.click()`);
 for(let i=0;i<100&&!releaseReceiptFile;i++)await pause(20);
 check(typeof releaseReceiptFile==='function','Fixture holds the protected file response while the active business changes');
 const pendingReceiptReads=receiptFileReads.length;
 await evaluate(`qa.tenant='${otherTenant}';qa.identity='receipt-other-owner';qa.mount()`);await ready();
 releaseReceiptFile();releaseReceiptFile=null;
 await evaluate("qa.oldReceiptDownload.click()");
 await pause(100);
 check(await evaluate(`qa.receiptDownloads.length===2&&!${receiptDownload(secondPaymentId)}`)&&receiptFileReads.length===pendingReceiptReads,
   'A delayed receipt file and stale control cannot deliver a blob or start another read in the new business');
 await evaluate(`qa.tenant='${tenant}';qa.identity='receipt-reader';qa.role='member';qa.mount()`);await ready();
 await until(`!!${invoiceRow(targetInvoiceId)}`);
 check(await evaluate(`!${receiptDownload(secondPaymentId)}&&!${invoiceReceiptDownload(secondPaymentId)}&&!${receiptEdit}`),
   'Read-only users do not get private file download or receipt edit controls');
 await evaluate("qa.identity='receipt-owner-detach';qa.role='owner';qa.mount()");await ready();
 await until(`!!${receiptDownload(secondPaymentId)}`);
 const detachStart=calls.length;
 await evaluate(`${receiptEdit}.click();${receiptForm}.querySelector('[data-finance-receipt-remove-file]').click();`);
 await until(`${receiptForm}?.querySelector('[data-finance-receipt-remove-file]')?.checked`);
 await evaluate(`${receiptForm}.requestSubmit()`);
 await until(`!${receiptDownload(secondPaymentId)}&&!${receiptForm}`);
 const detach=mutableCalls(detachStart);
 check(detach.length===1&&detach[0].body.attachment===null&&!secondPayment.receipt.attachment&&
   secondPayment.receipt.reference===revisedReference&&secondPayment.amountMinor===originalCash&&secondPayment.invoiceMatch.id===originalMatch,
   'Explicit attachment removal keeps the receipt reference and match while removing the stored file');

 const exportFrom='2026-11-05',exportThrough='2026-11-10',exportPaymentId='00000000-0000-4000-8000-000000000910';
 const exportReceiptId='00000000-0000-4000-8000-000000000911',expenseReceiptId='00000000-0000-4000-8000-000000000912';
 const linkedInvoice={...invoice(101),status:'sent',issueDate:'2026-10-28',issuedOn:'2026-10-29'};
 const inRangeInvoice={...invoice(102,'EUR'),status:'sent',issueDate:'2026-10-30',issuedOn:exportFrom};
 const voidInvoice={...invoice(104),status:'void',issueDate:exportFrom,issuedOn:exportThrough};
 const excludedInvoices=[
   {...invoice(103),status:'sent',issueDate:exportFrom},
   {...invoice(105),status:'sent',issueDate:exportFrom,issuedOn:'2026-11-11'},
   {...invoice(106),tenantId:otherTenant,status:'sent',issueDate:exportFrom,issuedOn:exportThrough},
 ];
 await until(`!!${exportButton}`);
 check(await evaluate("!document.querySelector('.finance-table').textContent.includes('Export payment at period end')"),
   'Export fixture starts with an Accounting view that predates the saved export rows');
 rows.push(
   paymentRow(exportPaymentId,'Export payment at period end',{date:exportThrough,
     invoiceMatch:{id:randomUUID(),invoiceId:linkedInvoice.id,matchedAt:'2026-11-10T18:00:00.000Z',matchedBy:'synthetic'},
     receipt:{id:exportReceiptId,reference:'Export payment proof',url:null,attachment:receiptMetadata,savedAt:'2026-11-10T18:30:00.000Z',savedBy:'synthetic'}}),
   paymentRow('export-eur-start','Export rental at period start',{date:exportFrom,amountMinor:-2050,currency:'EUR',category:'Equipment',
     receipt:{id:expenseReceiptId,reference:'Export rental proof',url:null,attachment:receiptMetadata,savedAt:'2026-11-05T18:30:00.000Z',savedBy:'synthetic'}}),
   paymentRow('export-excluded-before','Export excluded earlier row',{date:'2026-11-04'}),
   paymentRow('export-excluded-after','Export excluded later row',{date:'2026-11-11'}),
   paymentRow('export-excluded-test','Export excluded test row',{date:exportFrom,testMode:true}),
   paymentRow('export-excluded-void','Export excluded void row',{date:exportThrough,voidedAt:'2026-11-10T19:00:00.000Z'}),
   paymentRow('export-excluded-foreign','Export excluded cross-business row',{date:exportThrough,tenantId:otherTenant}),
 );
 const rowsBeforeExport=structuredClone(rows);
 receiptFiles.set(exportPaymentId,receiptBytes);
 receiptFiles.set('export-eur-start',receiptBytes);
 invoices.push(linkedInvoice,inRangeInvoice,voidInvoice,...excludedInvoices);
 version++;invoiceVersion++;
 await evaluate(`${exportButton}.click()`);
 await until(`!!${exportDialog}`);
 check(await evaluate(`(() => {
   const date=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'})
     .formatToParts().map(part=>[part.type,part.value]));
   const form=${exportForm};
   return form.elements.from.value===date.year+'-'+date.month+'-01'&&
     form.elements.through.value===date.year+'-'+date.month+'-'+date.day;
 })()`),'Date-range dialog defaults to the current Chicago month through today');
 const invalidRangeStart=calls.length;
 await setExportRange(exportThrough,exportFrom);
 await evaluate(`${exportForm}.requestSubmit()`);
 check(await evaluate(`${exportForm}.elements.through.getAttribute('aria-invalid')==='true'`)&&calls.length===invalidRangeStart,
   'A reversed date range is rejected in the dialog before a saved-record read');
 await setExportRange(exportFrom,exportThrough);
 const exportStart=calls.length,exportReadStart=receiptFileReads.length,exportDownloadStart=await evaluate("qa.receiptDownloads.length");
 invoiceMode='error';
 await evaluate(`${exportForm}.requestSubmit()`);
 await until("Boolean(document.querySelector('[data-accounting-export-error]')?.textContent.trim())");
 check(await evaluate(`qa.receiptDownloads.length===${exportDownloadStart}&&
   ${exportForm}.elements.from.value==='${exportFrom}'&&${exportForm}.elements.through.value==='${exportThrough}'`),
   'A failed authoritative invoice read preserves the chosen dates and does not start a partial ZIP');
 invoiceMode='ready';
 await evaluate(`${exportForm}.requestSubmit()`);
 await until(`qa.receiptDownloads.length===${exportDownloadStart+1}`);
 const zip=await evaluate("qa.receiptDownloads.at(-1)"),members=zipMembers(zip.content);
 check(zip.type==='application/zip'&&zip.name.endsWith('.zip')&&zip.name.includes(exportFrom)&&zip.name.includes(exportThrough)&&
   members.size===4&&members.has('transactions.csv')&&members.has('invoices.csv'),
   'A successful retry produces one ZIP with both CSV files and both saved receipts');
 const transactionCsv=members.get('transactions.csv').toString('utf8');
 const invoiceCsv=members.get('invoices.csv').toString('utf8');
 const transactionLines=transactionCsv.split(/\r?\n/u),invoiceLines=invoiceCsv.split(/\r?\n/u).filter(Boolean);
 const paymentLine=transactionLines.find(line=>line.includes(exportPaymentId));
 const expenseLine=transactionLines.find(line=>line.includes('export-eur-start'));
 const receiptNames=[...members.keys()].filter(name=>name.startsWith('receipts/'));
 const paymentFile=receiptNames.find(name=>paymentLine?.includes(name));
 const expenseFile=receiptNames.find(name=>expenseLine?.includes(name));
 check(paymentLine?.includes(linkedInvoice.id)&&paymentLine.includes('USD')&&paymentLine.includes(exportThrough)&&
   expenseLine?.includes('EUR')&&expenseLine.includes(exportFrom)&&
   paymentFile!==expenseFile&&members.get(paymentFile)?.equals(receiptBytes)&&members.get(expenseFile)?.equals(receiptBytes)&&
   !transactionCsv.includes('export-excluded-'),
   'Transactions covers both dates and currencies, carries the linked invoice and separate receipt files, and excludes void, test, foreign and out-of-range rows');
 check(invoiceCsv.includes(linkedInvoice.id)&&invoiceCsv.includes(inRangeInvoice.id)&&
   invoiceLines.find(line=>line.includes(voidInvoice.id))?.includes(',"void",')&&
   excludedInvoices.every(row=>!invoiceCsv.includes(row.id))&&invoiceLines.length===4,
   'Invoices includes the linked out-of-range invoice and actual in-range issues with their saved status, and excludes foreign and document-date-only invoices');
 const exportReads=calls.slice(exportStart);
 check(exportReads.filter(call=>call.path==='/api/finance/ledger'&&call.tenant===tenant).length>=2&&
   exportReads.filter(call=>call.path==='/api/invoices'&&call.tenant===tenant).length>=2&&
   JSON.stringify(receiptFileReads.slice(exportReadStart))===JSON.stringify([
     {id:'export-eur-start',tenant,receiptId:expenseReceiptId,authorized:true},
     {id:exportPaymentId,tenant,receiptId:exportReceiptId,authorized:true},
   ])&&mutableCalls(exportStart).length===0&&JSON.stringify(rows)===JSON.stringify(rowsBeforeExport),
   'Export reads authoritative invoice and ledger data again, fetches only the current receipts, and makes no writes');

 if(await evaluate(`Boolean(${exportDialog})`)){
  await evaluate("document.querySelector('[data-accounting-export-cancel]')?.click()");
 }
 await evaluate(`${exportButton}.click()`);
 await until(`!!${exportForm}`);
 await setExportRange(exportFrom,exportThrough);
 await evaluate(`qa.staleExportForm=${exportForm}`);
 holdReceiptFile=true;
 await evaluate(`${exportForm}.requestSubmit()`);
 for(let i=0;i<100&&!releaseReceiptFile;i++)await pause(20);
 check(typeof releaseReceiptFile==='function','Fixture holds export receipt data across a business switch');
 const switchReadCount=receiptFileReads.length;
 await evaluate(`window.dispatchEvent(new Event('pf:business-switch-start'));qa.tenant='${otherTenant}';qa.identity='export-other-owner';qa.mount()`);await ready();
 releaseReceiptFile();releaseReceiptFile=null;
 await evaluate("qa.staleExportForm.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));");
 await pause(100);
 check(await evaluate(`qa.receiptDownloads.length===${exportDownloadStart+1}&&!${exportDialog}`)&&
   receiptFileReads.length===switchReadCount&&mutableCalls(exportStart).length===0,
   'Switching businesses discards an in-progress ZIP and the stale form cannot restart it');
 await evaluate(`qa.tenant='${tenant}';qa.identity='export-reader';qa.role='member';qa.mount()`);await ready();
 check(await evaluate(`!${exportButton}&&!${exportDialog}`),
   'A read-only session has no private export action');

 const editableId='invoice-110',heldEditId='invoice-111';
 const editProjectId='00000000-0000-4000-8000-000000000920',editClientId='00000000-0000-4000-8000-000000000921';
 const originalInvoiceDraft={...invoice(110),projectId:editProjectId,clientContactId:editClientId,clientName:'Editable billing client',
   clientCompany:'Editable client company',clientAddress:'Saved billing address',notes:'Original editable notes'};
 const heldInvoiceDraft=invoice(111);
 const issuedDraft={...invoice(112),issuedOn:'2026-12-09'};
 const editPayment=paymentRow('invoice-edit-payment','Draft deposit',{amountMinor:2500,invoiceMatch:{
   id:randomUUID(),invoiceId:editableId,matchedAt:'2026-12-07T17:00:00.000Z',matchedBy:'synthetic'}});
 invoices.push(originalInvoiceDraft,heldInvoiceDraft,issuedDraft);
 rows.push(editPayment);version++;invoiceVersion++;
 const originalNumberForEdit=originalInvoiceDraft.number,originalStoredAt=originalInvoiceDraft.createdAt;
 await evaluate("qa.identity='edit-owner';qa.role='owner';qa.mount()");await ready();
 await until(`!!${invoiceEditAction(editableId)}`);
 const invoiceFocusStart=calls.length;
 check(await evaluate(`qa.openProjectInvoice('${editableId}','${expenseProjectId}')`)==='unavailable',
   'Project invoice focus refuses a saved invoice linked to a different job');
 await until("document.querySelector('[data-saved-invoices] [role=status]')?.textContent.includes('no longer available for the selected project')");
 check(await evaluate(`!${invoiceRow(editableId)}.open&&qa.openProjectInvoice('${editableId}','${editProjectId}')==='opened'`),
   'Project invoice focus accepts the exact saved job and invoice combination');
 await until(`${invoiceRow(editableId)}?.open&&document.activeElement===${invoiceRow(editableId)}.querySelector('summary')`);
 check(mutableCalls(invoiceFocusStart).length===0,'Project invoice focus opens the exact saved details without an accounting write');
 check(await evaluate(`!${invoiceEditAction(issuedId)}&&!${invoiceEditAction(targetInvoiceId)}&&!${invoiceEditAction(issuedDraft.id)}`),
   'Neither sent invoices nor a draft with a recorded issue date have an Edit draft action');
 await openInvoiceEdit(editableId);
 await until(`!!${editDraftForm}`);
 check(await evaluate(`(() => {const p=${editDraftPanel},f=${editDraftForm},e=f.elements;
   return p.querySelector('h3').textContent.includes('${originalNumberForEdit}')&&
     e.clientName.value==='Editable billing client'&&e.clientCompany.value==='Editable client company'&&
     e.clientEmail.value==='invoice@example.invalid'&&e.clientAddress.value==='Saved billing address'&&
     e.issueDate.value==='2026-12-07'&&e.dueDate.value==='2026-12-21'&&e.notes.value==='Original editable notes'&&
     e.description.value.includes('Production scope')&&e.quantity.value==='1'&&e.unitPrice.value==='123.45'&&
     e.currency.value==='USD'&&e.currency.readOnly&&!e.projectId&&!e.clientContactId&&
     !!p.querySelector('[data-invoice-edit-client]')&&!!p.querySelector('[data-invoice-edit-project]');})()`),
   'Edit opens the original saved invoice terms and line items, with fixed contact/project and matched currency');
 await setEditFields({notes:'Owner typed notes before another editor updated the draft'});
 const staleEditStart=calls.length,staleInvoiceRevision=originalInvoiceDraft.updatedAt;
 originalInvoiceDraft.notes='Newer saved notes from another session';
 originalInvoiceDraft.updatedAt=new Date(Date.parse(staleInvoiceRevision)+5000).toISOString();
 invoiceVersion++;
 await saveInvoiceEdit();
 await until(`${editDraftForm}?.querySelector('[data-invoice-save]')?.disabled&&
   Boolean(${editDraftForm}?.querySelector('[data-invoice-error]')?.textContent.trim())`);
 const staleEdit=mutableCalls(staleEditStart)[0];
 check(mutableCalls(staleEditStart).length===1&&staleEdit.path===draftEditPath(editableId)&&staleEdit.body.expected_updated_at===staleInvoiceRevision&&
   originalInvoiceDraft.notes==='Newer saved notes from another session'&&await evaluate(`
    ${editDraftForm}.elements.notes.value==='Owner typed notes before another editor updated the draft'&&
    ${editDraftForm}.elements.notes.matches(':disabled')`),
   'A stale draft save preserves the owner’s attempted values for review and cannot overwrite the newer server revision');
 await evaluate(`${editDraftForm}.querySelector('[data-invoice-reload-draft]').click()`);
 await until(`${editDraftForm}?.elements.notes.value==='Newer saved notes from another session'`);
 check(await evaluate(`!${editDraftForm}.elements.notes.matches(':disabled')`),
   'Reload saved draft opens an editable copy of the exact latest server revision');
 const lowerTotalStart=calls.length;
 await setEditFields({unitPrice:'1.00'});
 await saveInvoiceEdit();
 check(mutableCalls(lowerTotalStart).length===0&&await evaluate(`
   ${editDraftForm}.querySelector('[data-invoice-error]').textContent.includes('matched payments')`),
   'A total below the matched payment is rejected without an invoice write');
 await setEditFields({clientCompany:'Revised billing company',description:'Edited stage coverage',quantity:'2.5',unitPrice:'80.00',
   taxRatePct:'5',discount:'5.00',notes:'Reviewed terms for the revised coverage.'});
 check(await evaluate(`${editDraftPanel}.querySelector('[data-invoice-total=totalMinor]').textContent.includes('205.00')`),
   'The draft editor recalculates line, tax, discount and invoice totals before saving');
 const saveEditStart=calls.length,applyRevision=originalInvoiceDraft.updatedAt,applyVersion=invoiceVersion;
 const beforeEditNumber=invoices.length,beforeEditLedger=JSON.stringify(rows);
 loseDraftEditResponse=true;
 await saveInvoiceEdit();
 await until(`${editDraftForm}?.querySelector('[data-invoice-save]')?.textContent.includes('Retry original changes')`);
 check(originalInvoiceDraft.totalMinor===20500&&invoiceVersion===applyVersion+1&&
   await evaluate(`${editDraftForm}.elements.notes.value==='Reviewed terms for the revised coverage.'&&
   ${editDraftForm}.elements.notes.matches(':disabled')`),
   'A committed but unacknowledged edit locks the exact draft for the original retry');
 await saveInvoiceEdit();
 await until(`!${editDraftPanel}&&${invoiceRow(editableId)}?.textContent.includes('Edited stage coverage')`);
 const updates=mutableCalls(saveEditStart),update=updates[0]?.body;
 check(updates.length===2&&updates.every(call=>call.method==='PATCH'&&call.path===draftEditPath(editableId)&&call.tenant===tenant)&&
   JSON.stringify(updates[1].body)===JSON.stringify(update)&&draftEditAttempts.has(update.request_id)&&
   update.expected_updated_at===applyRevision&&update.invoice.lineItems[0].unitPriceMinor===8000&&update.invoice.discountMinor===500&&
   invoiceVersion===applyVersion+1&&invoices.length===beforeEditNumber,
   'Retry replays the same saved-draft PATCH, exact revision, stable request ID and billable fields once');
 check(originalInvoiceDraft.id===editableId&&originalInvoiceDraft.number===originalNumberForEdit&&
   originalInvoiceDraft.projectId===editProjectId&&originalInvoiceDraft.clientContactId===editClientId&&
   originalInvoiceDraft.status==='draft'&&originalInvoiceDraft.createdAt===originalStoredAt&&JSON.stringify(rows)===beforeEditLedger&&
   await evaluate(`${invoiceRow(editableId)}?.querySelector('[data-invoice-matched-amount]')?.textContent.includes('25.00')`),
   'Saved edit keeps the invoice number, linked records and existing matched payment without a new ledger event');

 await until(`!!${invoiceEditAction(heldEditId)}`);
 await openInvoiceEdit(heldEditId);
 await setEditFields({notes:'Private draft changed in the original workspace'});
 await evaluate(`qa.oldDraftEditForm=${editDraftForm}`);
 const switchedEditStart=calls.length;
 holdDraftEdit=true;
 await saveInvoiceEdit();
 for(let i=0;i<100&&!releaseDraftEdit;i++)await pause(20);
 check(typeof releaseDraftEdit==='function','Fixture delays the confirmed draft update during an account switch');
 await evaluate(`window.dispatchEvent(new Event('pf:business-switch-start'));qa.tenant='${otherTenant}';qa.identity='edit-other-owner';qa.mount()`);await ready();
 await until("document.querySelector('[data-saved-invoices]').textContent.includes('Synthetic invoice client 99')");
 releaseDraftEdit();releaseDraftEdit=null;
 await evaluate("qa.oldDraftEditForm.dispatchEvent(new SubmitEvent('submit',{bubbles:true,cancelable:true}));");
 await pause(100);
 check(await evaluate(`!${editDraftPanel}&&!${invoiceRow(heldEditId)}&&
   !document.querySelector('[data-saved-invoices]').textContent.includes('Private draft changed in the original workspace')`)&&
   mutableCalls(switchedEditStart).length===1&&mutableCalls(switchedEditStart)[0].tenant===tenant,
   'Late update and stale edit form cannot cross into the newly selected workspace');
 await evaluate(`qa.tenant='${tenant}';qa.identity='edit-reader';qa.role='member';qa.mount()`);await ready();
 await until(`!!${invoiceRow(editableId)}`);
 check(await evaluate(`!${invoiceEditAction(editableId)}&&!${editDraftPanel}`)&&mutableCalls(switchedEditStart).length===1,
   'Read-only access never presents or sends a draft edit');

 const historicalDraft={...invoice(113),source:'document_analysis',
   lineItems:[{description:'Historically negotiated service',quantity:2,unitPriceMinor:5000,amountMinor:8750}],
   subtotalMinor:8750,taxRatePct:10,taxMinor:875,discountMinor:625,totalMinor:9000};
 invoices.push(historicalDraft);invoiceVersion++;
 await evaluate("qa.identity='historical-draft-owner';qa.role='owner';qa.mount()");await ready();
 await until(`!!${invoiceEditAction(historicalDraft.id)}`);
 await openInvoiceEdit(historicalDraft.id);
 const visibleTotals=()=>evaluate(`[${editDraftPanel}.querySelector('[data-invoice-line-total]'),
    ${editDraftPanel}.querySelector('[data-invoice-total=totalMinor]')].map(node=>node.textContent.trim())`);
 check(JSON.stringify(await visibleTotals())===JSON.stringify(['$87.50','$90.00']),
   'The editor previews the historical saved line amount and total');
 await setEditFields({notes:'Billing note updated without changing prices'});
 const billingOnlyStart=calls.length;
 check(JSON.stringify(await visibleTotals())===JSON.stringify(['$87.50','$90.00']),
   'Changing only notes keeps the original fiscal preview');
 await saveInvoiceEdit();
 await until(`!${editDraftPanel}&&${invoiceRow(historicalDraft.id)}?.textContent.includes('Billing note updated without changing prices')`);
 const billingOnly=mutableCalls(billingOnlyStart);
 const billedFields=billingOnly[0]?.body.invoice;
 check(billingOnly.length===1&&billingOnly[0].path===draftEditPath(historicalDraft.id)&&
    JSON.stringify(billedFields.lineItems)===JSON.stringify([{description:'Historically negotiated service',quantity:2,unitPriceMinor:5000}])&&
    billedFields.taxRatePct===10&&billedFields.discountMinor===625&&billedFields.currency==='USD'&&
    !Object.hasOwn(billedFields,'totalMinor')&&await evaluate(`${invoiceRow(historicalDraft.id)}.textContent.includes('$90.00')`),
   'A billing-only PATCH keeps original fiscal inputs, and the native saved view shows the authoritative total');
 await openInvoiceEdit(historicalDraft.id);
 await setEditFields({unitPrice:'60.00'});
 check(JSON.stringify(await visibleTotals())===JSON.stringify(['$120.00','$125.75']),
   'Changing the unit price explicitly reprices the historical line in the editor');
 const repricedStart=calls.length;
 await saveInvoiceEdit();
 await until(`!${editDraftPanel}&&${invoiceRow(historicalDraft.id)}?.textContent.includes('$125.75')`);
 const repriced=mutableCalls(repricedStart);
 check(repriced.length===1&&repriced[0].path===draftEditPath(historicalDraft.id)&&
   repriced[0].body.invoice.lineItems[0].unitPriceMinor===6000,
   'The explicit edit sends the new unit price and renders the acknowledged total');

 const bankInvoice={...invoice(120,'EUR'),status:'sent',issuedOn:'2026-12-07',updatedAt:'2026-12-07T17:00:00.000Z'};
 const lateBankInvoice={...invoice(121),status:'sent',issuedOn:'2026-12-07',updatedAt:'2026-12-07T17:00:00.000Z'};
 const voidedPaymentInvoice=invoices.find(row=>row.id===voidInvoiceId);
 invoices.push(bankInvoice,lateBankInvoice);invoiceVersion++;
 await evaluate("qa.identity='record-payment-owner';qa.role='owner';qa.mount()");await ready();
 await until("!!document.querySelector('[data-invoice-search]')");
 await searchInvoice(voidedPaymentInvoice.number);
 await until(`!!${invoiceRow(voidInvoiceId)}`);
 check(await evaluate(`!${recordPaymentAction(voidInvoiceId)}`),'A saved void invoice has no Record payment action');
 await searchInvoice(bankInvoice.number);
 await until(`!!${recordPaymentAction(bankInvoice.id)}`);
 await openRecordPayment(bankInvoice.id);
 await until(`!!${recordPaymentForm}`);
 const received='2026-12-10',account='Studio euro checking';
 const previewAction=recordPaymentForm+'.querySelector(\'[data-act="invoice-record-payment-preview-file"]\')';
 const previewStatus=recordPaymentForm+'.querySelector(\'[data-invoice-record-payment-preview-status]\')';
 check(await evaluate(`(() => {const f=${recordPaymentForm},currency=f.elements.currency,date=f.elements.receivedOn;
   return f.dataset.id==='${bankInvoice.id}'&&f.textContent.includes('EUR')&&(!currency||currency.readOnly||currency.disabled)&&
     f.elements.amount.value===''&&date.value===''&&date.required&&date.validity.valueMissing&&Boolean(date.max)&&!${previewAction};
 })()`),'Amount and received date start blank, the date is required, and currency stays fixed to the invoice');
 const paymentStart=calls.length,preRecordedCount=rows.length,preRecordedVersion=version;
 const prePaymentInvoice=JSON.stringify(bankInvoice),prePaymentInvoiceCount=invoices.length;
 await setRecordPaymentFields({amount:'40.00',account});
 await evaluate(`${recordPaymentForm}.requestSubmit()`);
 await until(`/received date/i.test(${recordPaymentForm}.querySelector('[data-invoice-record-payment-error]')?.textContent)`);
 check(mutableCalls(paymentStart).length===0&&rows.length===preRecordedCount&&version===preRecordedVersion,
   'A valid amount without an explicitly selected date saves nothing');
 await setRecordPaymentFields({amount:'999.00',receivedOn:received});
 await evaluate(`${recordPaymentForm}.requestSubmit()`);
 await until(`Boolean(${recordPaymentForm}.querySelector('[data-invoice-record-payment-error]')?.textContent.trim())`);
 check(mutableCalls(paymentStart).length===0,'A payment above the verified remaining balance cannot write to the ledger');
 await setRecordPaymentFields({amount:'40.00',receivedOn:'9999-12-31',account});
 await evaluate(`${recordPaymentForm}.requestSubmit()`);
 check(mutableCalls(paymentStart).length===0&&await evaluate(`!${recordPaymentForm}.elements.receivedOn.validity.valid`),
   'A future received date remains invalid and sends no payment request');
 await setRecordPaymentFields({receivedOn:''});
 await evaluate(`const input=${recordPaymentForm}.querySelector('[data-invoice-record-payment-file]');
   const bytes=Uint8Array.from(atob(${JSON.stringify(receiptContent)}),value=>value.charCodeAt(0));
   const transfer=new DataTransfer();
   transfer.items.add(new File([bytes],${JSON.stringify(receiptName)},{type:${JSON.stringify(receiptMedia)}}));
   const originalSlice=Blob.prototype.slice;
   Blob.prototype.slice=function(start,end,...args){
     const part=originalSlice.call(this,start,end,...args);
     if(this.name===${JSON.stringify(receiptName)}&&start===0&&end===20){
       const read=part.arrayBuffer.bind(part);
       part.arrayBuffer=()=>new Promise(resolve=>{qa.finishReceiptRead=resolve;}).then(read);
     }
     return part;
   };
   qa.restoreReceiptSlice=()=>{Blob.prototype.slice=originalSlice;};
   input.files=transfer.files; input.dispatchEvent(new Event('change',{bubbles:true}));`);
 await until(`${recordPaymentForm}.querySelector('[data-invoice-record-payment-file-name]')?.textContent.includes(${JSON.stringify(receiptName)})`);
 check(await evaluate(`${previewAction}?.disabled&&/Checking receipt/.test(${previewStatus}?.textContent)&&typeof qa.finishReceiptRead==='function'`),
   'Preview becomes available only after selection has prepared the file bytes');
 await evaluate('qa.restoreReceiptSlice();qa.finishReceiptRead();');
 await until(`${previewAction}?.disabled===false`);
 const previewCallStart=calls.length,previewBlockedStart=blocked.length;
 await evaluate(`qa.captureReceiptPreview=true;qa.failReceiptPreview=true;
   qa.originalPreviewWindowOpen=window.open;qa.previewWindowOpenCalls=0;
   window.open=()=>{qa.previewWindowOpenCalls++;return null;};
   ${previewAction}.click();`);
 await until(`Boolean(${previewStatus}?.textContent.trim())`);
 check(await evaluate(`qa.receiptPreviews.length===0&&${recordPaymentForm}.elements.receivedOn.value===''&&
   ${recordPaymentForm}.querySelector('[data-invoice-record-payment-file-name]').textContent.includes(${JSON.stringify(receiptName)})`),
   'A local preview error keeps the selected original and leaves the actual date blank');
 await evaluate(`qa.failReceiptPreview=false;${previewAction}.click()`);
 await until('qa.receiptPreviews.length===1');
 const capturedPreview=await evaluate('qa.receiptPreviews[0]');
 check(capturedPreview.href.startsWith('blob:'+origin+'/')&&capturedPreview.target==='_blank'&&
   capturedPreview.rel.split(/\s+/u).includes('noopener')&&capturedPreview.rel.split(/\s+/u).includes('noreferrer')&&
   capturedPreview.download===null&&capturedPreview.type===receiptMedia&&capturedPreview.content===receiptContent&&
   await evaluate(`(() => {const f=${recordPaymentForm};return qa.previewWindowOpenCalls===0&&f.elements.receivedOn.value===''&&
     f.elements.amount.value==='40.00'&&f.elements.account.value===${JSON.stringify(account)};})()`),
   'Preview receipt opens the exact typed original through a local isolated anchor and leaves the received date blank');
 await evaluate('window.open=qa.originalPreviewWindowOpen;qa.captureReceiptPreview=false;');
 check(calls.length===previewCallStart&&blocked.length===previewBlockedStart&&rows.length===preRecordedCount&&
   version===preRecordedVersion&&JSON.stringify(bankInvoice)===prePaymentInvoice,
   'Previewing the attachment makes no external request and leaves the invoice and ledger intact');

 await setRecordPaymentFields({receivedOn:received});
 loseRecordedPaymentResponse=true;
 await evaluate(`${recordPaymentForm}.requestSubmit()`);
 await until(`Boolean(${recordPaymentForm}?.querySelector('[data-invoice-record-payment-error]')?.textContent.trim())`);
 const originalPayment=mutableCalls(paymentStart)[0]?.body;
 const paymentAttempt=recordedPaymentAttempts.get(originalPayment?.request_id);
 check(recordedPaymentAttempts.size===1&&rows.length===preRecordedCount+1&&version===preRecordedVersion+1&&
   await evaluate(`(() => {const f=${recordPaymentForm};return f.elements.amount.value==='40.00'&&f.elements.amount.matches(':disabled')&&
     f.elements.receivedOn.value==='${received}'&&f.querySelector('[data-invoice-record-payment-file-name]').textContent.includes(${JSON.stringify(receiptName)});})()`),
   'A committed 503 keeps the exact recorded amount, backdate and chosen receipt locked for retry');
 await evaluate(`${recordPaymentForm}.querySelector('[data-invoice-record-payment-save]').click()`);
 await until(`!${recordPaymentForm}&&${invoiceRow(bankInvoice.id)}?.querySelector('[data-invoice-balance]')?.textContent.includes('83.45')`);
 const paymentWrites=mutableCalls(paymentStart),recorded=paymentAttempt.recorded,recordedPayment=paymentAttempt.transaction;
 check(paymentWrites.length===2&&paymentWrites.every(call=>call.method==='POST'&&call.path===recordPaymentPath(bankInvoice.id)&&call.tenant===tenant)&&
   JSON.stringify(paymentWrites[1].body)===JSON.stringify(originalPayment)&&
   originalPayment.expected_updated_at===bankInvoice.updatedAt&&originalPayment.amount_minor===4000&&
   originalPayment.received_on===received&&originalPayment.account===account&&
   JSON.stringify(originalPayment.attachment)===JSON.stringify({file_name:receiptName,media_type:receiptMedia,content_base64:receiptContent}),
   'Retry sends the identical bank-payment record with its original revision, request ID, account and receipt bytes');
 check(rows.length===preRecordedCount+1&&version===preRecordedVersion+1&&
   invoices.length===prePaymentInvoiceCount&&JSON.stringify(bankInvoice)===prePaymentInvoice&&
   recorded.transactionId===recordedPayment.id&&recordedPayment.amountMinor===4000&&recordedPayment.currency==='EUR'&&
   recordedPayment.date===received&&recordedPayment.account===account&&recordedPayment.category==='Service income'&&recordedPayment.source==='manual'&&
   recordedPayment.invoiceMatch.id===recorded.matchId&&recordedPayment.invoiceMatch.invoiceId===bankInvoice.id&&
   recordedPayment.receipt.reference===receiptName&&JSON.stringify(recordedPayment.receipt.attachment)===JSON.stringify(receiptMetadata)&&
   await evaluate(`${invoiceRow(bankInvoice.id)}.querySelector('[data-invoice-matched-amount]').textContent.includes('40.00')`),
   'One saved EUR income entry carries the invoice match and named attachment, updating its balance with invoice status unchanged');
 const recordPaymentDownloadStart=await evaluate('qa.receiptDownloads.length'),positivePaymentReads=receiptFileReads.length;
 await evaluate(`${invoiceRow(bankInvoice.id)}.open=true;${invoiceReceiptDownload(recorded.transactionId)}.click()`);
 await until(`qa.receiptDownloads.length===${recordPaymentDownloadStart+1}`);
 check(JSON.stringify(await evaluate('qa.receiptDownloads.at(-1)'))===JSON.stringify({name:receiptName,type:receiptMedia,content:receiptContent})&&
   JSON.stringify(receiptFileReads.slice(positivePaymentReads))===JSON.stringify([{id:recorded.transactionId,tenant,receiptId:recordedPayment.receipt.id,authorized:true}]),
   'The matched payment downloads its actual stored receipt bytes under the current receipt ID');
 await evaluate("const currency=document.querySelector('[data-finance-currency]');currency.value='EUR';currency.dispatchEvent(new Event('change',{bubbles:true}));");
 await until(`document.querySelector('.finance-table').textContent.includes('Payment for ${bankInvoice.number}')`);
 check(await evaluate(`!!${receiptDownload(recorded.transactionId)}`),'The same newly recorded entry and file are visible in the native EUR ledger');

 await searchInvoice(lateBankInvoice.number);
 await until(`!!${recordPaymentAction(lateBankInvoice.id)}`);
 await openRecordPayment(lateBankInvoice.id);
 await setRecordPaymentFields({amount:'10.00',receivedOn:received});
 await evaluate(`qa.oldRecordedPaymentForm=${recordPaymentForm}`);
 const paymentSwitchStart=calls.length;
 holdRecordedPayment=true;
 await evaluate(`${recordPaymentForm}.requestSubmit()`);
 for(let i=0;i<100&&!releaseRecordedPayment;i++)await pause(20);
 check(typeof releaseRecordedPayment==='function','Fixture held a confirmed recorded-payment response before switching businesses');
 await evaluate(`window.dispatchEvent(new Event('pf:business-switch-start'));qa.tenant='${otherTenant}';qa.identity='record-payment-other';qa.mount()`);await ready();
 await until("document.querySelector('[data-saved-invoices]').textContent.includes('Synthetic invoice client 99')");
 releaseRecordedPayment();releaseRecordedPayment=null;
 await evaluate("qa.oldRecordedPaymentForm.dispatchEvent(new SubmitEvent('submit',{bubbles:true,cancelable:true}));");
 await pause(100);
 check(mutableCalls(paymentSwitchStart).length===1&&mutableCalls(paymentSwitchStart)[0].tenant===tenant&&
   await evaluate(`!${recordPaymentForm}&&!${invoiceRow(lateBankInvoice.id)}&&
    !document.querySelector('.finance-table').textContent.includes('Payment for ${lateBankInvoice.number}')`),
   'Switching businesses prevents a late outcome or stale form from affecting the new accounting scope');
 await evaluate(`qa.tenant='${tenant}';qa.identity='record-payment-reader';qa.role='member';qa.mount()`);await ready();
 await until("!!document.querySelector('[data-invoice-search]')");
 await searchInvoice(bankInvoice.number);
 await until(`!!${invoiceRow(bankInvoice.id)}`);
 check(await evaluate(`!${recordPaymentAction(bankInvoice.id)}&&!${recordPaymentForm}`)&&mutableCalls(paymentSwitchStart).length===1,
   'Read-only users can view the saved invoice with no Record payment action or write');

 await cdp.send('Emulation.setTimezoneOverride',{timezoneId:'America/Chicago'});
 await evaluate("qa.identity='expense-owner';qa.role='owner';qa.mount()");await ready();
 await until(`!!${expenseOpen}`);
 check(await evaluate(`${expenseOpen}.textContent.trim()==='Record expense'&&
   !!${expenseOpen}.closest('[data-finance-receipts]')&&
   !${expenseOpen}.closest('[data-finance-manage]')`),'Accounting exposes Record expense directly alongside transactions and receipts');
 await evaluate(`${expenseOpen}.click()`);
 await until(`${expenseForm}?.elements.project_id.querySelector('option[value="${expenseProjectId}"]')`);
 check(await evaluate(`(() => {const form=${expenseForm};
   return form.elements.spent_on.value===form.elements.spent_on.max&&form.elements.amount.value===''&&
     form.elements.project_id.value===''&&form.elements.project_id.textContent.includes(${JSON.stringify(expenseProjectTitle)})&&
     !form.elements.project_id.textContent.includes('Private project from another business');
 })()`),'Expense starts on the current Chicago date and offers a saved project without selecting it automatically');
 const expenseStart=calls.length,initialExpenseCount=rows.length,initialExpenseVersion=version;
 const expenseFields={description:'QA venue rental',spent_on:'2026-12-10',amount:'42.75',currency:'USD',
   category:'Equipment',account:'Studio business card',project_id:expenseProjectId,receipt_reference:'Invoice from the venue'};
 await setExpenseFields({...expenseFields,spent_on:'9999-12-31'});
 await evaluate(`${expenseForm}.requestSubmit()`);
 check(mutableCalls(expenseStart).length===0&&await evaluate(`!${expenseForm}.elements.spent_on.validity.valid`),
   'An expense cannot be dated in the future');
 await setExpenseFields({spent_on:expenseFields.spent_on});
 await evaluate(`const input=${expenseForm}.elements.receipt_attachment;
   const bytes=Uint8Array.from(atob(${JSON.stringify(receiptContent)}),value=>value.charCodeAt(0));
   const transfer=new DataTransfer();
   transfer.items.add(new File([bytes],${JSON.stringify(receiptName)},{type:${JSON.stringify(receiptMedia)}}));
   input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));`);
 await until(`${expenseForm}.textContent.includes(${JSON.stringify(receiptName)})`);
 await screenshot('expense-form-390','[data-finance-expense-form]');
 loseExpenseResponse=true;
 await evaluate(`${expenseForm}.requestSubmit()`);
 await until(`Boolean(${expenseForm}?.querySelector('[data-finance-expense-error]')?.textContent.trim())`);
 const originalExpense=mutableCalls(expenseStart)[0]?.body;
 const storedExpense=expenseAttempts.get(originalExpense?.request_id)?.transaction;
 check(rows.length===initialExpenseCount+1&&version===initialExpenseVersion+1&&!!storedExpense&&
   await evaluate(`(() => {const form=${expenseForm};return form.elements.amount.value==='42.75'&&
     form.elements.amount.matches(':disabled')&&form.textContent.includes(${JSON.stringify(receiptName)});
   })()`),'An ambiguous expense response retains and locks the original amount and receipt for retry');
 await until(`!${expenseSave}.disabled`);
 await evaluate(`${expenseSave}.click()`);
 await until(`!${expenseForm}&&!!${receiptDownload(storedExpense.id)}`);
 const expenseWrites=mutableCalls(expenseStart);
 check(expenseWrites.length===2&&expenseWrites.every(call=>call.path===expensesPath&&call.method==='POST'&&call.tenant===tenant)&&
   JSON.stringify(expenseWrites[1].body)===JSON.stringify(originalExpense)&&originalExpense.amount_minor===4275&&
   originalExpense.spent_on===expenseFields.spent_on&&originalExpense.category===expenseFields.category&&
   originalExpense.description===expenseFields.description&&originalExpense.currency===expenseFields.currency&&
   originalExpense.project_id===expenseProjectId&&originalExpense.account===expenseFields.account&&
   originalExpense.receipt_reference===expenseFields.receipt_reference&&
   JSON.stringify(originalExpense.attachment)===JSON.stringify({file_name:receiptName,media_type:receiptMedia,content_base64:receiptContent}),
   'Retry sends the same original positive amount, business, project, category, reference and exact receipt bytes');
 check(expenseAttempts.size===1&&rows.length===initialExpenseCount+1&&version===initialExpenseVersion+1&&
   storedExpense.amountMinor===-4275&&storedExpense.projectId===expenseProjectId&&storedExpense.clientContactId===expenseClientId&&
   storedExpense.receipt.reference===expenseFields.receipt_reference&&!storedExpense.invoiceMatch&&
   await evaluate(`(() => {
     const link=document.querySelector('[data-expense-project-link]');
     const row=link?.closest('[role=row]');
     const date=row?.querySelector('time');
     return link?.dataset.expenseProjectLink==='${expenseProjectId}'&&link.getAttribute('href')==='#page/business-projects'&&
       link.textContent.includes(${JSON.stringify(expenseProjectTitle)})&&
       row?.textContent.includes('42.75')&&date?.dateTime==='${expenseFields.spent_on}'&&date.textContent.trim()==='Dec 10';
   })()`),'The expense appears once in the ledger with its saved project, negative amount and exact Chicago date');
 check(await evaluate(`(() => {
   let selected=null;
   window.addEventListener('pf:open-finance-expense-project',event=>{selected=event.detail;},{once:true});
   document.querySelector('[data-expense-project-link]').click();
   return selected?.tenantId==='${tenant}'&&selected.kind==='project'&&selected.recordId==='${expenseProjectId}';
 })()`),'The expense project link requests the exact saved project in its own business');
 const expenseReceiptReadStart=receiptFileReads.length,expenseDownloadStart=await evaluate('qa.receiptDownloads.length');
 await evaluate(`${receiptDownload(storedExpense.id)}.click()`);
 await until(`qa.receiptDownloads.length===${expenseDownloadStart+1}`);
 check(JSON.stringify(await evaluate('qa.receiptDownloads.at(-1)'))===JSON.stringify({name:receiptName,type:receiptMedia,content:receiptContent})&&
   JSON.stringify(receiptFileReads.slice(expenseReceiptReadStart))===JSON.stringify([{id:storedExpense.id,tenant,receiptId:storedExpense.receipt.id,authorized:true}]),
   'The initial expense attachment downloads from its saved transaction without a follow-up receipt mutation');
 await evaluate(`${exportButton}.click()`);
 await until(`!!${exportForm}`);
 await setExportRange(expenseFields.spent_on,expenseFields.spent_on);
 await evaluate(`${exportForm}.requestSubmit()`);
 await until(`qa.receiptDownloads.length===${expenseDownloadStart+2}`);
 const expenseArchive=zipMembers((await evaluate('qa.receiptDownloads.at(-1)')).content);
 const [expenseHeader,...expenseLines]=expenseArchive.get('transactions.csv').toString('utf8').split(/\r?\n/u);
 const savedExpenseLine=expenseLines.find(line=>line.includes(storedExpense.id));
 const expenseArchiveFile=[...expenseArchive.keys()].find(name=>name.startsWith('receipts/')&&savedExpenseLine?.includes(name));
 check(expenseHeader.endsWith('project_id,project_title,client_contact_id,invoice_project_id,invoice_client_contact_id')&&savedExpenseLine?.includes(expenseProjectId)&&
   savedExpenseLine.includes(expenseProjectTitle)&&savedExpenseLine.includes(expenseClientId)&&
   expenseArchive.get(expenseArchiveFile)?.equals(receiptBytes),
   'Accounting export carries the saved project and client IDs alongside the original expense attachment');

 await cdp.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
 await evaluate(`${expenseOpen}.click()`);
 await until(`!!${expenseForm}`);
 await screenshot('expense-form-1440','[data-finance-expense-form]');
 const expenseLeaveStart=calls.length,expenseLeaveCount=rows.length;
 await setExpenseFields({description:'QA parking on a previous route',spent_on:'2026-12-10',
   amount:'6.30',currency:'USD',category:'Travel'});
 holdExpenseResponse=true;
 await evaluate(`${expenseForm}.requestSubmit()`);
 for(let i=0;i<100&&!releaseExpense;i++)await pause(20);
 check(typeof releaseExpense==='function','Expense fixture holds an acknowledged write before leaving Accounting');
 await evaluate("document.querySelector('[data-workspace-page-body]').remove()");
 await evaluate(`const workspace=document.createElement('div');
   workspace.dataset.workspacePageBody='';
   workspace.innerHTML='<main id="mount"></main>';
   document.body.append(workspace);qa.render();`);
 releaseExpense();releaseExpense=null;
 await until(`${expenseSave}?.textContent==='Retry original expense'&&!${expenseSave}.disabled`);
 await evaluate(`${expenseSave}.click()`);
 await until(`!${expenseForm}&&document.querySelector('.finance-table').textContent.includes('QA parking on a previous route')`);
 const expenseLeaveWrites=mutableCalls(expenseLeaveStart);
 check(rows.length===expenseLeaveCount+1&&expenseLeaveWrites.length===2&&
   expenseLeaveWrites.every(call=>call.path===expensesPath&&call.tenant===tenant)&&
   JSON.stringify(expenseLeaveWrites[0].body)===JSON.stringify(expenseLeaveWrites[1].body)&&
   !Object.hasOwn(expenseLeaveWrites[0].body,'attachment')&&!Object.hasOwn(expenseLeaveWrites[0].body,'project_id'),
   'Returning to Accounting restores the original retriable expense without duplicating it or requiring a receipt or project');
 await evaluate(`${expenseOpen}.click()`);
 await until(`!!${expenseForm}`);
 await setExpenseFields({description:'Private pending ChicagoShots expense',spent_on:'2026-12-10',
   amount:'6.00',currency:'USD',category:'Equipment'});
 await evaluate(`qa.oldExpenseForm=${expenseForm}`);
 const expenseSwitchStart=calls.length;
 holdExpenseResponse=true;
 await evaluate(`${expenseForm}.requestSubmit()`);
 for(let i=0;i<100&&!releaseExpense;i++)await pause(20);
 check(typeof releaseExpense==='function','Expense fixture holds an acknowledged write while the business changes');
 await evaluate(`window.dispatchEvent(new Event('pf:business-switch-start'));qa.tenant='${otherTenant}';qa.identity='expense-other';qa.mount()`);
 await ready();
 releaseExpense();releaseExpense=null;
 await evaluate("qa.oldExpenseForm.dispatchEvent(new SubmitEvent('submit',{bubbles:true,cancelable:true}));");
 await pause(100);
 check(mutableCalls(expenseSwitchStart).length===1&&mutableCalls(expenseSwitchStart)[0].tenant===tenant&&
   await evaluate(`!${expenseForm}&&!document.querySelector('.finance-table').textContent.includes('Private pending ChicagoShots expense')&&
     !document.querySelector('[data-expense-project-link]')`),
   'Late expense results and stale forms stay out of the newly selected business');
 await evaluate(`qa.tenant='${tenant}';qa.identity='expense-reader';qa.role='member';qa.mount()`);await ready();
 check(await evaluate(`!${expenseOpen}&&!${expenseForm}`)&&mutableCalls(expenseSwitchStart).length===1,
   'Read-only access exposes no expense form or expense write');

 const importedReceipt={id:randomUUID(),reference:'CSV receipt already on file',url:null,
   savedAt:'2026-12-11T18:00:00.000Z',savedBy:'synthetic-original',
   attachment:{fileName:receiptName,mediaType:receiptMedia,byteLength:receiptBytes.length,
     sha256:createHash('sha256').update(receiptBytes).digest('hex')}};
 const importedExpense=paymentRow(importedExpenseId,'Imported equipment cost',{date:'2026-12-11',amountMinor:-5075,
   category:'Equipment',source:'file_import',sourceReference:'csv-line-17',receipt:importedReceipt,
   reconciliationStatus:'reconciled'});
 const projectLinkEvidence=row=>JSON.stringify(Object.entries(row).filter(([name])=>
   !['projectId','projectTitle','clientContactId','projectLinkRevision'].includes(name)));
 const importedBeforeLink=projectLinkEvidence(importedExpense);
 const transfer=paymentRow(transferExpenseId,'Excluded account transfer',{date:'2026-12-11',amountMinor:-6075,
   category:'Transfer'});
 const providerExpense=paymentRow(providerExpenseId,'Unassigned feed parking cost',{date:'2026-12-10',amountMinor:-1275,
   category:'Travel',source:'provider_sync'});
 rows=[importedExpense,transfer,providerExpense,paymentRow(paymentId,'Positive client payment')];version++;
 receiptFiles.set(importedExpenseId,receiptBytes);
 await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 await evaluate("qa.identity='link-owner';qa.role='owner';qa.mount()");await ready();
 await until(`!!${projectLinkOpen(importedExpenseId)}`);
 check(await evaluate(`!!${projectLinkOpen(providerExpenseId)}&&!${projectLinkOpen(transferExpenseId)}&&!${projectLinkOpen(paymentId)}`),
   'Project assignment is available for recorded imported and provider expenses only, excluding transfers and income');
 await selectFinanceFilter('unassigned-expenses');
 check(await evaluate(`!!${expenseTx(importedExpenseId)}&&!!${expenseTx(providerExpenseId)}&&!${expenseTx(transferExpenseId)}&&!${expenseTx(paymentId)}`),
   'The unassigned expense queue isolates eligible costs that have no saved project');
 await evaluate(`${projectLinkOpen(importedExpenseId)}.click()`);
 await until(`${projectLinkSelect}?.querySelector('option[value="${expenseProjectId}"]')`);
 await evaluate(`const input=${projectLinkForm}.elements.search;input.value='qa music';
   input.dispatchEvent(new Event('input',{bubbles:true}));`);
 await until(`${projectLinkSelect}?.querySelector('option[value="${expenseSecondProjectId}"]')&&!${projectLinkSelect}.querySelector('option[value="${expenseProjectId}"]')`);
 check(await evaluate(`!${projectLinkEditor}.textContent.includes('Private project from another business')`),
   'The project picker searches saved ChicagoShots project or client names and excludes foreign records');
 await evaluate(`const input=${projectLinkForm}.elements.search;input.value='';
   input.dispatchEvent(new Event('input',{bubbles:true}));`);
 await until(`${projectLinkSelect}?.querySelector('option[value="${expenseProjectId}"]')`);
 await pickExpenseProject(expenseProjectId);
 await screenshot('expense-project-link-390','[data-finance-expense-link-editor]');
 const linkStart=calls.length, linkStartVersion=version, ledgerCountBeforeLink=rows.length;
 loseProjectLinkResponse=true;
 await evaluate(`${projectLinkForm}.requestSubmit()`);
 await until(`Boolean(${projectLinkEditor}?.querySelector('[data-finance-expense-link-error]')?.textContent.trim())`);
 const initialLink=mutableCalls(linkStart)[0]?.body;
 check(importedExpense.projectId===expenseProjectId&&version===linkStartVersion+1&&
   await evaluate(`${projectLinkSelect}.matches(':disabled')&&${projectLinkSelect}.value==='${expenseProjectId}'`),
   'An unconfirmed assignment keeps the selected job locked and the original request available to retry');
 await until(`!${projectLinkSave}.disabled`);
 await evaluate(`${projectLinkSave}.click()`);
 await until(`!${projectLinkEditor}&&!${expenseTx(importedExpenseId)}`);
 const linkWrites=mutableCalls(linkStart),linkedRevision=importedExpense.projectLinkRevision;
 check(linkWrites.length===2&&linkWrites.every(call=>call.path===projectLinkPath(importedExpenseId)&&call.method==='PATCH'&&call.tenant===tenant)&&
   JSON.stringify(linkWrites[1].body)===JSON.stringify(initialLink)&&initialLink.tenant_id===tenant&&initialLink.project_id===expenseProjectId&&
   initialLink.expected_link_revision===null&&['expected_link_revision','project_id','request_id','tenant_id'].every(name=>Object.hasOwn(initialLink,name))&&
   Object.keys(initialLink).length===4&&version===linkStartVersion+1&&rows.length===ledgerCountBeforeLink&&
   projectLinkEvidence(importedExpense)===importedBeforeLink&&importedExpense.clientContactId===expenseClientId&&
   await evaluate("document.querySelector('[data-finance-filter]').value==='unassigned-expenses'"),
   'Exact retry confirms one scoped assignment, preserves the existing financial record and receipt, and leaves the remaining queue open');

 await selectFinanceFilter('all');
 await until(`${projectExpenseAnchor(importedExpenseId)}?.dataset.expenseProjectLink==='${expenseProjectId}'`);
 const linkDownloads=await evaluate('qa.receiptDownloads.length');
 const linkReceiptReads=receiptFileReads.length;
 await evaluate(`${receiptDownload(importedExpenseId)}.click()`);
 await until(`qa.receiptDownloads.length===${linkDownloads+1}`);
 check(JSON.stringify(await evaluate('qa.receiptDownloads.at(-1)'))===JSON.stringify({name:receiptName,type:receiptMedia,content:receiptContent})&&
   JSON.stringify(receiptFileReads.slice(linkReceiptReads))===JSON.stringify([{id:importedExpenseId,tenant,receiptId:importedReceipt.id,authorized:true}]),
   'The linked import still downloads the exact original attached receipt');
 await evaluate(`${exportButton}.click()`);
 await until(`!!${exportForm}`);
 await setExportRange('2026-12-11','2026-12-11');
 await evaluate(`${exportForm}.requestSubmit()`);
 await until(`qa.receiptDownloads.length===${linkDownloads+2}`);
 const linkedArchive=zipMembers((await evaluate('qa.receiptDownloads.at(-1)')).content);
 const linkedLine=linkedArchive.get('transactions.csv').toString('utf8').split(/\r?\n/u).find(line=>line.includes(importedExpenseId));
 const linkedReceiptName=[...linkedArchive.keys()].find(name=>name.startsWith('receipts/')&&linkedLine?.includes(name));
 check(linkedLine?.includes(expenseProjectId)&&linkedLine.includes(expenseProjectTitle)&&linkedLine.includes(expenseClientId)&&
   linkedArchive.get(linkedReceiptName)?.equals(receiptBytes),
   'Accounting ZIP shows the new project and client with the unchanged imported receipt bytes');
 await evaluate("document.querySelector('[data-accounting-export-cancel]').click()");
 await until(`!${exportDialog}`);

 await cdp.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
 await evaluate(`${projectLinkOpen(importedExpenseId)}.click()`);
 await until(`${projectLinkSelect}?.querySelector('option[value="${expenseSecondProjectId}"]')`);
 check(await evaluate(`${projectLinkSelect}.value==='${expenseProjectId}'&&!!${projectLinkRemove}`),
   'Changing a linked expense shows the currently saved project and offers removal');
 await pickExpenseProject(expenseSecondProjectId);
 await screenshot('expense-project-reassign-1440','[data-finance-expense-link-editor]');
 const reassignStart=calls.length;
 await evaluate(`${projectLinkSave}.click()`);
 await until(`!${projectLinkEditor}&&${projectExpenseAnchor(importedExpenseId)}?.dataset.expenseProjectLink==='${expenseSecondProjectId}'`);
 const reassign=mutableCalls(reassignStart);
 const reassignedRevision=importedExpense.projectLinkRevision;
 check(reassign.length===1&&reassign[0].body.expected_link_revision===linkedRevision&&reassign[0].body.project_id===expenseSecondProjectId&&
   importedExpense.clientContactId===expenseSecondClientId&&reassignedRevision!==linkedRevision&&projectLinkEvidence(importedExpense)===importedBeforeLink,
   'Reassignment uses the confirmed prior revision and only replaces saved job and client evidence');
 importedExpense.clientContactId=expenseClientId;version++;
 await evaluate("document.querySelector('[data-act=finance-refresh]').click()");
 await ready();
 await evaluate(`${projectLinkOpen(importedExpenseId)}.click()`);
 await until(`${projectLinkSelect}?.value==='${expenseSecondProjectId}'&&${projectLinkSave}?.textContent.includes('Repair client link')`);
 check(await evaluate(`${projectLinkEditor}.querySelector('[role=alert]')?.textContent.includes('different CRM client')&&
   !${projectLinkSave}.disabled`),
   'An expense with a client conflict can reaffirm its existing project and exposes a clear repair action');
 const clientRepairStart=calls.length;
 await evaluate(`${projectLinkSave}.click()`);
 await until(`!${projectLinkEditor}`);
 const clientRepair=mutableCalls(clientRepairStart),clientRepairRevision=importedExpense.projectLinkRevision;
 check(clientRepair.length===1&&clientRepair[0].body.project_id===expenseSecondProjectId&&
   clientRepair[0].body.expected_link_revision===reassignedRevision&&importedExpense.clientContactId===expenseSecondClientId&&
   clientRepairRevision!==reassignedRevision&&projectLinkEvidence(importedExpense)===importedBeforeLink,
   'Reapplying the same project repairs only the client association and advances its revision');
 await evaluate(`${projectLinkOpen(importedExpenseId)}.click()`);
 await until(`!!${projectLinkRemove}&&!${projectLinkRemove}.disabled`);
 const latestLinkRevision=randomUUID();
 Object.assign(importedExpense,{projectId:expenseProjectId,projectTitle:expenseProjectTitle,
   clientContactId:expenseClientId,projectLinkRevision:latestLinkRevision});version++;
 const staleProjectUnlinkStart=calls.length;
 await evaluate(`${projectLinkRemove}.click()`);
 const refreshAssignment=`${projectLinkEditor}.querySelector('[data-act="finance-expense-link-reload"]')`;
 await until(`${refreshAssignment}&&!${refreshAssignment}.disabled`);
 const staleProjectUnlink=mutableCalls(staleProjectUnlinkStart);
 check(staleProjectUnlink.length===1&&staleProjectUnlink[0].body.expected_link_revision===clientRepairRevision&&
   importedExpense.projectLinkRevision===latestLinkRevision&&importedExpense.projectId===expenseProjectId&&
   await evaluate(`${projectLinkRemove}.disabled&&${projectLinkSave}.disabled`),
   'A stale removal cannot overwrite another assignment and offers an explicit ledger refresh');
 await evaluate(`${refreshAssignment}.click()`);
 await until(`${projectLinkSelect}.value==='${expenseProjectId}'&&!${projectLinkRemove}.disabled`);
 check(mutableCalls(staleProjectUnlinkStart).length===1&&projectLinkEvidence(importedExpense)===importedBeforeLink&&
   await evaluate(`${projectLinkEditor}.textContent.includes('${expenseProjectTitle}')`),
   'Refreshing a conflict loads the current project for review without automatically resubmitting');
 const assignmentUnlinkStart=calls.length;
 await evaluate(`${projectLinkRemove}.click()`);
 await until(`!${projectLinkEditor}&&!${projectExpenseAnchor(importedExpenseId)}`);
 const unlink=mutableCalls(assignmentUnlinkStart),unlinkedRevision=importedExpense.projectLinkRevision;
 check(unlink.length===1&&unlink[0].body.project_id===null&&unlink[0].body.expected_link_revision===latestLinkRevision&&
   unlinkedRevision!==latestLinkRevision&&!Object.hasOwn(importedExpense,'projectId')&&!Object.hasOwn(importedExpense,'clientContactId')&&
   projectLinkEvidence(importedExpense)===importedBeforeLink,
   'Unlink removes only the project evidence and keeps a new assignment revision and original receipt');
 await selectFinanceFilter('unassigned-expenses');
 await until(`!!${expenseTx(importedExpenseId)}`);
 await evaluate(`${projectLinkOpen(importedExpenseId)}.click()`);
 await until(`${projectLinkSelect}?.querySelector('option[value="${expenseProjectId}"]')`);
 await pickExpenseProject(expenseProjectId);
 await evaluate(`qa.previousLinkForm=${projectLinkForm}`);
 const linkSwitchStart=calls.length;
 holdProjectLinkResponse=true;
 await evaluate(`${projectLinkForm}.requestSubmit()`);
 for(let i=0;i<100&&!releaseProjectLink;i++)await pause(20);
 check(typeof releaseProjectLink==='function','Fixture holds an already saved assignment during a business switch');
 await evaluate(`window.dispatchEvent(new Event('pf:business-switch-start'));qa.tenant='${otherTenant}';qa.identity='link-other';qa.mount()`);
 await ready();
 releaseProjectLink();releaseProjectLink=null;
 await evaluate("qa.previousLinkForm.dispatchEvent(new SubmitEvent('submit',{bubbles:true,cancelable:true}));");
 await pause(100);
 const linkSwitchCalls=mutableCalls(linkSwitchStart);
 check(linkSwitchCalls.length===1&&linkSwitchCalls[0].tenant===tenant&&linkSwitchCalls[0].body.expected_link_revision===unlinkedRevision&&
   await evaluate(`!${projectLinkEditor}&&!${expenseTx(importedExpenseId)}&&!document.querySelector('.finance-table').textContent.includes('${expenseProjectTitle}')`),
   'The late assignment and detached editor cannot expose or modify another business');
 await evaluate(`qa.tenant='${tenant}';qa.identity='link-reader';qa.role='member';qa.mount()`);
 await ready();await until(`!!${expenseTx(importedExpenseId)}`);
 check(await evaluate(`!${projectLinkOpen(importedExpenseId)}&&!${projectLinkEditor}`)&&mutableCalls(linkSwitchStart).length===1,
   'Read-only access has no assignment mutation control for the saved expense');

 const linkedJobA=expenseProjectId,linkedJobB='00000000-0000-4000-8000-000000001006';
 const missingLinkedClient='00000000-0000-4000-8000-000000001007';
 fixtureProjects.set(linkedJobB,{title:'Arena recap for QA Athletics',customer:'QA Athletics',clientContactId:expenseClientId});
 fixtureProjects.set(missingLinkedClient,{title:'Unassigned project with the same billing name',customer:'QA Athletics'});
 const invoiceLinkOwnerIdentity='invoice-link-owner',invoiceLinkReaderIdentity='invoice-link-reader';
 const originalLinkedInvoice={...invoice(130,'EUR'),id:'00000000-0000-4000-8000-000000001130',
   status:'sent',issuedOn:'2026-12-09',clientContactId:expenseClientId,clientCompany:'QA Athletics',source:'document_analysis'};
 const unassignedInvoice={...invoice(131),id:'00000000-0000-4000-8000-000000001131',status:'paid'};
 const voidLinkInvoice={...invoice(132),id:'00000000-0000-4000-8000-000000001132',status:'void'};
 invoices=[originalLinkedInvoice,unassignedInvoice,voidLinkInvoice];invoiceVersion++;
 const matchedJobDeposit=paymentRow(randomUUID(),'Existing fixture production deposit',{
   amountMinor:2750,currency:'EUR',invoiceMatch:{id:randomUUID(),invoiceId:originalLinkedInvoice.id,matchedAt:'2026-12-10T20:00:00Z',matchedBy:'synthetic'},
   receipt:{id:randomUUID(),reference:'Existing deposit receipt',url:null,savedAt:'2026-12-10T20:00:00Z',savedBy:'synthetic'},
 });
 rows=[matchedJobDeposit];version++;
 const preservedInvoiceFields=row=>JSON.stringify(Object.entries(row).filter(([key])=>!['projectId','updatedAt'].includes(key)));
 const originalLinkedFields=preservedInvoiceFields(originalLinkedInvoice),originalPaymentFields=JSON.stringify(rows),originalLedgerRevision=version;
 const linkAction=id=>`document.querySelector('[data-act="invoice-project-link"][data-id="${id}"]')`;
 const invoiceLinkForm="document.querySelector('[data-finance-invoice-project-editor]')";
 const invoiceProjectSelect=`${invoiceLinkForm}?.elements.projectId`;
 const invoiceLinkSubmit=`${invoiceLinkForm}?.querySelector('button[type="submit"]')`;
 const unlinkInvoice=`${invoiceLinkForm}?.querySelector('[data-act="invoice-project-link-remove"]')`;
 const refreshInvoiceLink=`${invoiceLinkForm}?.querySelector('[data-act="invoice-project-link-reload"]')`;
 const refreshInvoiceProjects=`${invoiceLinkForm}?.querySelector('[data-act="invoice-project-link-retry-projects"]')`;
 const enabledInvoiceLinkOption=id=>`Boolean(${invoiceProjectSelect}?.querySelector('option[value="${id}"]:not(:disabled)'))`;
 const openInvoiceLink=id=>evaluate(`${invoiceRow(id)}.open=true;${linkAction(id)}.click()`);
 const chooseInvoiceProject=id=>evaluate(`const picker=${invoiceProjectSelect};picker.value=${JSON.stringify(id)};
   picker.dispatchEvent(new Event('change',{bubbles:true}));`);
 const searchInvoiceProjects=value=>evaluate(`const input=${invoiceLinkForm}.elements.search;input.value=${JSON.stringify(value)};
   input.dispatchEvent(new Event('input',{bubbles:true}));`);

 await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 await evaluate(`qa.identity='${invoiceLinkOwnerIdentity}';qa.role='owner';qa.mount()`);
 await ready();await until(`!!${linkAction(originalLinkedInvoice.id)}`);
 check(await evaluate(`!!${linkAction(unassignedInvoice.id)}&&!${linkAction(voidLinkInvoice.id)}`),
   'Accounting exposes project assignment for saved non-void invoices, including imported issued and paid invoices');
 const invoiceLinkOpenStart=calls.length,invoiceLinkRevision=originalLinkedInvoice.updatedAt;
 await openInvoiceLink(originalLinkedInvoice.id);
 await until(`${enabledInvoiceLinkOption(linkedJobA)}&&${enabledInvoiceLinkOption(linkedJobB)}`);
 check(await evaluate(`!${enabledInvoiceLinkOption(expenseSecondProjectId)}&&!${enabledInvoiceLinkOption(missingLinkedClient)}&&
   !${invoiceLinkForm}.textContent.includes('Private project from another business')`)&&mutableCalls(invoiceLinkOpenStart).length===0,
   'The invoice project picker verifies the exact saved client and never matches names or makes a write on open');
 await searchInvoiceProjects('arena recap');
 await until(`${enabledInvoiceLinkOption(linkedJobB)}&&!${enabledInvoiceLinkOption(linkedJobA)}`);
 await searchInvoiceProjects('');
 await until(enabledInvoiceLinkOption(linkedJobA));
 await chooseInvoiceProject(linkedJobA);
 const projectBeforeClientChange=fixtureProjects.get(linkedJobA);
 fixtureProjects.set(linkedJobA,{...projectBeforeClientChange,clientContactId:expenseSecondClientId});
 const conflictStart=calls.length;
 await evaluate(`${invoiceLinkForm}.requestSubmit()`);
 await until(`Boolean(${refreshInvoiceProjects}&&!${refreshInvoiceProjects}.disabled)`);
 check(mutableCalls(conflictStart).length===1&&mutableCalls(conflictStart)[0].body.project_id===linkedJobA&&
   !originalLinkedInvoice.projectId&&originalLinkedInvoice.updatedAt===invoiceLinkRevision,
   'A project changing clients after selection cannot place the issued invoice on another client’s job');
 fixtureProjects.set(linkedJobA,projectBeforeClientChange);
 await evaluate(`${refreshInvoiceProjects}.click()`);
 await until(`!${refreshInvoiceProjects}&&${enabledInvoiceLinkOption(linkedJobA)}&&!${invoiceProjectSelect}.disabled`);
 check(await evaluate(`!${invoiceLinkForm}.querySelector('[data-finance-invoice-project-error]')`),
   'Refreshing saved projects clears the resolved client conflict and restores compatible choices');
 await chooseInvoiceProject(linkedJobA);
 await screenshot('invoice-project-link-390','[data-finance-invoice-project-editor]');
 const startInvoiceLink=calls.length;
 loseInvoiceLinkResponse=true;
 await evaluate(`${invoiceLinkForm}.requestSubmit()`);
 await until(`${invoiceLinkSubmit}?.textContent.includes('Retry original')`);
 check(await evaluate(`${invoiceProjectSelect}.disabled&&${invoiceProjectSelect}.value==='${linkedJobA}'`)&&
   originalLinkedInvoice.projectId===linkedJobA,
   'A lost acknowledgement retains the selected job and original invoice assignment request');
 await evaluate(`${invoiceLinkSubmit}.click()`);
 await until(`!${invoiceLinkForm}`);
 const linkInvoiceWrites=mutableCalls(startInvoiceLink),confirmedInvoiceRevision=originalLinkedInvoice.updatedAt;
 const expectedInvoiceLinkBody={tenant_id:tenant,project_id:linkedJobA,expected_updated_at:invoiceLinkRevision,
   request_id:linkInvoiceWrites[0]?.body.request_id};
 check(linkInvoiceWrites.length===2&&linkInvoiceWrites.every(call=>call.method==='PATCH'&&call.path===invoiceLinkPath(originalLinkedInvoice.id))&&
   Boolean(expectedInvoiceLinkBody.request_id)&&
   linkInvoiceWrites.every(call=>Object.entries(expectedInvoiceLinkBody).every(([key,value])=>call.body[key]===value)&&Object.keys(call.body).length===4)&&
   invoiceLinkAttempts.size===1&&originalLinkedInvoice.projectId===linkedJobA&&confirmedInvoiceRevision!==invoiceLinkRevision&&
   preservedInvoiceFields(originalLinkedInvoice)===originalLinkedFields&&JSON.stringify(rows)===originalPaymentFields&&version===originalLedgerRevision,
   'Retry changes only the project and invoice revision, preserving the number, terms, recorded issue date, client, matched payment and receipt');
 await until(`${invoiceRow(originalLinkedInvoice.id)}?.open&&document.activeElement===${invoiceRow(originalLinkedInvoice.id)}.querySelector('summary')`);
 check(await evaluate(`qa.openProjectInvoice('${originalLinkedInvoice.id}','${linkedJobA}')==='opened'`),
   'The confirmed link opens the exact invoice through the saved project navigation');
 await until(`${invoiceRow(originalLinkedInvoice.id)}?.open&&document.activeElement===${invoiceRow(originalLinkedInvoice.id)}.querySelector('summary')`);
 check(await evaluate(`${invoiceRow(originalLinkedInvoice.id)}?.querySelector('[data-invoice-matched-amount]')?.textContent.includes('27.50')`),
   'The linked issued invoice still shows its original matched payment');

 await cdp.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
 await openInvoiceLink(originalLinkedInvoice.id);
 await until(`${invoiceProjectSelect}?.value==='${linkedJobA}'&&${unlinkInvoice}&&!${unlinkInvoice}.disabled`);
 const newerRevision=new Date(Date.parse(confirmedInvoiceRevision)+1).toISOString();
 originalLinkedInvoice.updatedAt=newerRevision;invoiceVersion++;
 await chooseInvoiceProject(linkedJobB);
 const staleInvoiceLinkStart=calls.length;
 await screenshot('invoice-project-reassign-1440','[data-finance-invoice-project-editor]');
 await evaluate(`${invoiceLinkForm}.requestSubmit()`);
 await until(`Boolean(${refreshInvoiceLink}&&! ${refreshInvoiceLink}.disabled)`);
 check(mutableCalls(staleInvoiceLinkStart).length===1&&mutableCalls(staleInvoiceLinkStart)[0].body.expected_updated_at===confirmedInvoiceRevision&&
   originalLinkedInvoice.projectId===linkedJobA&&preservedInvoiceFields(originalLinkedInvoice)===originalLinkedFields,
   'A stale invoice revision cannot replace the current job and offers an explicit invoice refresh');
 await evaluate(`${refreshInvoiceLink}.click()`);
 await until(`${invoiceProjectSelect}?.value==='${linkedJobA}'&&${unlinkInvoice}&&!${unlinkInvoice}.disabled`);
 await chooseInvoiceProject(linkedJobB);
 await evaluate(`${invoiceLinkForm}.requestSubmit()`);
 await until(`!${invoiceLinkForm}`);
 check(mutableCalls(staleInvoiceLinkStart).length===2&&mutableCalls(staleInvoiceLinkStart)[1].body.expected_updated_at===newerRevision&&
   originalLinkedInvoice.projectId===linkedJobB&&JSON.stringify(rows)===originalPaymentFields,
   'Refreshing a conflict allows a deliberate reassignment to another project for the same client');
 await openInvoiceLink(originalLinkedInvoice.id);
 await until(`${invoiceProjectSelect}?.value==='${linkedJobB}'&&${unlinkInvoice}&&!${unlinkInvoice}.disabled`);
 const removeInvoiceLinkStart=calls.length;
 await evaluate(`${unlinkInvoice}.click()`);
 await until(`!${invoiceLinkForm}`);
 check(mutableCalls(removeInvoiceLinkStart).length===1&&mutableCalls(removeInvoiceLinkStart)[0].body.project_id===null&&
   !Object.hasOwn(originalLinkedInvoice,'projectId')&&preservedInvoiceFields(originalLinkedInvoice)===originalLinkedFields,
   'Clearing an assignment removes the job link and retains the invoice and billing evidence');

 await openInvoiceLink(originalLinkedInvoice.id);
 await until(enabledInvoiceLinkOption(linkedJobA));
 await chooseInvoiceProject(linkedJobA);
 const laterLinkStart=calls.length;
 loseInvoiceLinkResponse=true;
 await evaluate(`${invoiceLinkForm}.requestSubmit()`);
 await until(`${invoiceLinkSubmit}?.textContent.includes('Retry original')`);
 const originalAppliedRevision=originalLinkedInvoice.updatedAt;
 check(originalLinkedInvoice.projectId===linkedJobA,'A second lost acknowledgement leaves a real saved project assignment');
 originalLinkedInvoice.projectId=linkedJobB;
 originalLinkedInvoice.updatedAt=new Date(Date.parse(originalAppliedRevision)+1).toISOString();
 invoiceVersion++;
 await evaluate(`${invoiceLinkSubmit}.click()`);
 await until("document.querySelector('[data-saved-invoices] [role=status]')?.textContent.includes('The project link has since changed')");
 const laterLinkWrites=mutableCalls(laterLinkStart);
 check(laterLinkWrites.length===2&&JSON.stringify(laterLinkWrites[0].body)===JSON.stringify(laterLinkWrites[1].body)&&
   originalLinkedInvoice.projectId===linkedJobB&&preservedInvoiceFields(originalLinkedInvoice)===originalLinkedFields&&
   await evaluate(`qa.openProjectInvoice('${originalLinkedInvoice.id}','${linkedJobB}')==='opened'`),
   'A historic replay confirms the original change without overwriting the newer linked job');

 await openInvoiceLink(unassignedInvoice.id);
 await until(enabledInvoiceLinkOption(expenseSecondProjectId));
 await chooseInvoiceProject(expenseSecondProjectId);
 await evaluate(`qa.staleInvoiceLinkForm=${invoiceLinkForm}`);
 const movedInvoiceLinkStart=calls.length;
 holdInvoiceLinkResponse=true;
 await evaluate(`${invoiceLinkForm}.requestSubmit()`);
 for(let i=0;i<100&&!releaseInvoiceLink;i++)await pause(20);
 check(typeof releaseInvoiceLink==='function'&&unassignedInvoice.projectId===expenseSecondProjectId&&
   !Object.hasOwn(unassignedInvoice,'clientContactId'),
   'A legacy invoice can be assigned explicitly without inventing a saved client link');
 await evaluate(`window.dispatchEvent(new Event('pf:business-switch-start'));qa.tenant='${otherTenant}';qa.identity='invoice-link-other';qa.mount()`);
 await ready();
 releaseInvoiceLink();releaseInvoiceLink=null;
 await evaluate("qa.staleInvoiceLinkForm.dispatchEvent(new SubmitEvent('submit',{bubbles:true,cancelable:true}));");
 await pause(100);
 check(mutableCalls(movedInvoiceLinkStart).length===1&&await evaluate(`!${invoiceLinkForm}&&!${invoiceRow(unassignedInvoice.id)}`),
   'A detached editor and a late assignment acknowledgement cannot cross into another business');
 await evaluate(`qa.tenant='${tenant}';qa.identity='${invoiceLinkReaderIdentity}';qa.role='member';qa.mount()`);
 await ready();await until(`!!${invoiceRow(unassignedInvoice.id)}`);
 check(await evaluate(`!${linkAction(unassignedInvoice.id)}&&!${invoiceLinkForm}`)&&mutableCalls(movedInvoiceLinkStart).length===1,
   'Read-only members see the invoice without project assignment controls');

 check(await evaluate(`!${invoiceStatusFilter}?.querySelector('option[value=overdue]')`),
  'Read-only members do not get an unusable Overdue filter');
 const chicagoParts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{
  timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit',
 }).formatToParts().map(({type,value})=>[type,value]));
 const chicagoDate=[chicagoParts.year,chicagoParts.month,chicagoParts.day].join('-');
 const offsetDate=days=>new Date(Date.parse(chicagoDate+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);
 const ageingInvoice=(index,days,fields={})=>({
  ...invoice(index),status:'sent',issueDate:offsetDate(-16),issuedOn:offsetDate(-16),dueDate:offsetDate(days),
  createdAt:offsetDate(-16)+'T17:00:00Z',updatedAt:offsetDate(-16)+'T17:00:00Z',...fields,
 });
 const oldestOverdue=ageingInvoice(801,-5,{issuedOn:undefined,clientCompany:'Synthetic school collections'});
 const euroOverdue=ageingInvoice(802,-3,{currency:'EUR',clientCompany:'Synthetic European collections'});
 const wrongCurrencyMatch=ageingInvoice(803,-3);
 const laterOverdue=ageingInvoice(804,-2);
 const fullyMatched=ageingInvoice(805,-6);
 const dueTodayInvoice=ageingInvoice(806,0);
 const settledOrDraft=['draft','paid','void'].map((status,index)=>ageingInvoice(807+index,-7,{status}));
 const expectedOverdue=[oldestOverdue,euroOverdue,wrongCurrencyMatch,laterOverdue].map(row=>row.id);
 const matchedRow=(item,amountMinor,fields={})=>paymentRow(randomUUID(),'Synthetic payment evidence',{
  date:offsetDate(-1),amountMinor,currency:item.currency,
  invoiceMatch:{id:randomUUID(),invoiceId:item.id,matchedAt:offsetDate(-1)+'T17:00:00Z',matchedBy:'synthetic'},
  ...fields,
 });
 invoices=[...settledOrDraft,dueTodayInvoice,fullyMatched,laterOverdue,wrongCurrencyMatch,euroOverdue,oldestOverdue];
 rows=[
  matchedRow(oldestOverdue,4500),
  matchedRow(fullyMatched,fullyMatched.totalMinor),
  matchedRow(wrongCurrencyMatch,wrongCurrencyMatch.totalMinor,{currency:'EUR'}),
  matchedRow(laterOverdue,laterOverdue.totalMinor,{date:offsetDate(1)}),
 ];
 version++;
 invoiceVersion++;
 await visit(390);
 await ready();
 await until(`!!${invoiceStatusFilter}?.querySelector('option[value=overdue]')`);
 const overdueStart=calls.length;
 const overdueStatus="document.querySelector('[data-invoice-overdue-status]')";
 const overdueTotals="document.querySelector('[data-invoice-overdue-totals]')";
 const refreshOverdue=()=>evaluate("document.querySelector('[data-act=invoice-overdue-refresh]').click()");
 const overdueIds="Array.from(document.querySelectorAll('[data-saved-invoice]'),row=>row.dataset.savedInvoice)";
 const hasOverdueIds=ids=>`JSON.stringify(${overdueIds})===${JSON.stringify(JSON.stringify(ids))}`;
 const ageingBalance=id=>`${invoiceRow(id)}?.querySelector('[data-invoice-overdue-balance]')?.textContent`;
 const unavailable=`/unavailable|could not|couldn't|unable/i.test(${overdueStatus}?.textContent||'')`;
 overdueLedgerMode='error';
 await setInvoiceStatusFilter('overdue');
 await until(unavailable);
 check(await evaluate(`${invoiceStatusFilter}.value==='overdue'&&!${overdueIds}.length&&!${overdueTotals}&&
   document.querySelector('.finance-authority').textContent==='Saved ledger loaded'`),
  'A verified-payment read failure cannot show any overdue rows or totals even while the regular ledger is available');
 const missingEvidenceStart=calls.length;
 overdueLedgerMode='unverified';
 await refreshOverdue();
 await until(unavailable);
 check(calls.slice(missingEvidenceStart).some(call=>call.verifyPayments)&&await evaluate(`!${overdueIds}.length&&!${overdueTotals}`),
  'Successful ordinary ledger data without payment verification cannot substantiate the overdue list');
 overdueLedgerMode='ready';
 await refreshOverdue();
 await until(hasOverdueIds(expectedOverdue));
 check(await evaluate(`${ageingBalance(oldestOverdue.id)}?.includes('78.45')&&
   ${ageingBalance(euroOverdue.id)}?.includes('123.45')&&${ageingBalance(wrongCurrencyMatch.id)}?.includes('123.45')&&
   ${ageingBalance(laterOverdue.id)}?.includes('123.45')&&${overdueTotals}?.textContent.includes('325.35')&&
   ${overdueTotals}?.textContent.includes('123.45')`),
  'Known overdue totals preserve currencies and show only real remaining balances for legacy and issued invoices');
 await setInvoiceSearchFilter('Synthetic European collections');
 await until(hasOverdueIds([euroOverdue.id]));
 check(await evaluate(`${invoiceStatusFilter}.value==='overdue'`),'Searching by organization keeps the native Overdue filter active');
 await setInvoiceSearchFilter('');
 await until(hasOverdueIds(expectedOverdue));
 check(calls.slice(overdueStart).some(call=>call.verifyPayments&&call.scopedPaymentRead)&&mutableCalls(overdueStart).length===0,
  'Native Accounting obtains authorized verified payment evidence without writing while filtering');
 await screenshot('accounting-overdue-390','[data-saved-invoices]');
 await openRecordPayment(oldestOverdue.id);
 await setRecordPaymentFields({amount:'78.45',receivedOn:chicagoDate});
 const overduePaymentStart=calls.length,previousInvoice=JSON.stringify(oldestOverdue),previousRows=rows.length;
 loseRecordedPaymentResponse=true;
 await evaluate(`${recordPaymentForm}.requestSubmit()`);
 await until(`Boolean(${recordPaymentForm}?.querySelector('[data-invoice-record-payment-error]')?.textContent.trim())`);
 await refreshOverdue();
 await until(`${recordPaymentForm}?.elements.amount.value==='78.45'&&
   ${recordPaymentForm}.elements.amount.matches(':disabled')&&!!${invoiceRow(oldestOverdue.id)}?.open`);
 await evaluate(`${recordPaymentForm}.querySelector('[data-invoice-record-payment-save]').click()`);
 await until(`!${recordPaymentForm}&&${hasOverdueIds(expectedOverdue.slice(1))}`);
 const overdueWrites=mutableCalls(overduePaymentStart);
 check(overdueWrites.length===2&&overdueWrites.every(call=>call.path===recordPaymentPath(oldestOverdue.id)&&call.method==='POST')&&
   overdueWrites[0].body.amount_minor===7845&&rows.length===previousRows+1&&JSON.stringify(oldestOverdue)===previousInvoice&&
   JSON.stringify(overdueWrites[0].body)===JSON.stringify(overdueWrites[1].body)&&
   await evaluate(`${invoiceStatusFilter}.value==='overdue'&&
    (document.activeElement===${invoiceStatusFilter}||document.activeElement===${overdueStatus})`),
  'Full payment exits Overdue, preserves focus and saved invoice status, and a lost acknowledgement reuses the exact request once');
 await setInvoiceStatusFilter('all');
 await until(`!!${invoiceRow(oldestOverdue.id)}`);
 check(await evaluate(`${invoiceRow(oldestOverdue.id)}?.querySelector('[data-invoice-balance]')?.textContent.includes('0.00')`),
  'The paid balance is reflected on the same native invoice in All statuses');

 const additionalOverdue=Array.from({length:19},(_,index)=>ageingInvoice(850+index,-1));
 invoices.push(...additionalOverdue.slice().reverse());
 invoiceVersion++;
 const pagedOverdue=[...expectedOverdue.slice(1),...additionalOverdue.map(row=>row.id)];
 const pagesStart=calls.length;
 await setInvoiceStatusFilter('overdue');
 await until(hasOverdueIds(pagedOverdue.slice(0,20)));
 const nextOverdue="document.querySelector('[data-act=invoice-older]')";
 const previousOverdue="document.querySelector('[data-act=invoice-newer]')";
 await evaluate(`${nextOverdue}.click()`);
 await until(hasOverdueIds(pagedOverdue.slice(20)));
 check(await evaluate(`${invoiceStatusFilter}.value==='overdue'&&!${nextOverdue}&&!!${previousOverdue}`),
  'The final Overdue page exposes every remaining invoice beyond the first twenty');
 await evaluate(`${previousOverdue}.click()`);
 await until(hasOverdueIds(pagedOverdue.slice(0,20)));
 check(mutableCalls(pagesStart).length===0,'Overdue page navigation preserves the same sorted read-only scope');

 const draftToVoid=ageingInvoice(901,5,{status:'draft',issuedOn:undefined,projectId:expenseProjectId,
   clientContactId:expenseClientId,clientCompany:'Synthetic linked studio'});
 const sentToVoid=ageingInvoice(902,-3,{projectId:expenseProjectId,clientContactId:expenseClientId});
 const matchedDraft=ageingInvoice(903,5,{status:'draft',issuedOn:undefined});
 const paidVoidCandidate=ageingInvoice(904,5,{status:'paid'});
 const legacyVoid=ageingInvoice(905,5,{status:'void'});
 const switchVoidCandidate=ageingInvoice(906,5,{status:'draft',issuedOn:undefined});
 const faultVoidCandidate=ageingInvoice(907,6);
 const linkedDeposit=matchedRow(matchedDraft,3456);
 invoices=[draftToVoid,sentToVoid,matchedDraft,paidVoidCandidate,legacyVoid,switchVoidCandidate,faultVoidCandidate];
 rows=[linkedDeposit];
 invoiceVersion++;
 version++;

 const voidAction=id=>`document.querySelector('[data-act="invoice-void-open"][data-id="${id}"]')`;
 const voidForm="document.querySelector('[data-finance-invoice-void-form]')";
 const voidDetails=id=>`${invoiceRow(id)}?.querySelector('[data-invoice-void-history]')`;
 const retryVoid=`(document.querySelector('[data-act=invoice-void-retry]') ||
   [...(${voidForm}?.querySelectorAll('button[type=submit]')||[])].find(button=>button.textContent.includes('Retry original void')))`;
 const voidReason='Duplicate synthetic billing for <camera work>';
 const canVoid=id=>`(${voidAction(id)} && !${voidAction(id)}.disabled)`;
 const openVoid=id=>evaluate(`${invoiceRow(id)}.open=true;${voidAction(id)}.click()`);
 const setVoidFields=fields=>evaluate(`for(const [name,value] of Object.entries(${JSON.stringify(fields)})){
    const field=${voidForm}.elements[name];field.value=value;field.dispatchEvent(new Event('input',{bubbles:true}));
  }`);
 const submitVoid=()=>evaluate(`${voidForm}.requestSubmit()`);
 const validateVoid=()=>evaluate(`${voidForm}.dispatchEvent(new SubmitEvent('submit',{bubbles:true,cancelable:true}))`);
 const bodyFields=['expected_updated_at','reason','request_id','tenant_id','voided_on'].sort();

 await visit(390);
 await ready();
 await until(`!!${invoiceRow(legacyVoid.id)}&&${canVoid(draftToVoid.id)}&&${canVoid(sentToVoid.id)}`);
 for(const row of [matchedDraft,paidVoidCandidate,legacyVoid])await evaluate(`${invoiceRow(row.id)}.open=true`);
 check(await evaluate(`!${canVoid(matchedDraft.id)}&&!${canVoid(paidVoidCandidate.id)}&&!${canVoid(legacyVoid.id)}&&
   /Void/i.test(${invoiceRow(legacyVoid.id)}.querySelector('summary')?.textContent||'')&&
   !${voidDetails(legacyVoid.id)}?.querySelector('time')`),
   'Matched deposits, paid invoices, and existing voids cannot be voided. A legacy void remains readable without a fabricated date');
 await setInvoiceStatusFilter('draft');
 await openVoid(draftToVoid.id);
 await until(`!!${voidForm}`);
 const voidStart=calls.length;
 const originalDraft=structuredClone(draftToVoid),originalLedger=structuredClone(rows);
 check(await evaluate(`${voidForm}.elements.voidedOn.value==='${chicagoDate}'&&${voidForm}.elements.voidedOn.max==='${chicagoDate}'`),
   'The actual void date defaults to the current Chicago business day');
 await validateVoid();
 await setVoidFields({reason:voidReason,voidedOn:offsetDate(1)});
 await validateVoid();
 check(mutableCalls(voidStart).length===0&&draftToVoid.status==='draft',
   'An empty reason or future void date cannot post a draft void even when native date validation is bypassed');
 await setVoidFields({reason:voidReason,voidedOn:offsetDate(-1)});
 loseVoidResponse=true;
 await submitVoid();
 await until(`!!${retryVoid}`);
 check(draftToVoid.status==='void'&&await evaluate(`${voidForm}?.elements.voidedOn.disabled&&${voidForm}?.elements.reason.disabled`),
   'An unconfirmed response locks the exact reason and actual date for retry');
 const voidRefreshStart=calls.length;
 await evaluate("document.querySelector('[data-act=invoice-refresh]').click()");
 await until(`!!${retryVoid}&&${invoiceStatusFilter}.value==='draft'`);
 for(let i=0;!calls.slice(voidRefreshStart).some(call=>call.method==='GET'&&call.path==='/api/invoices')&&i<100;i++)await pause(30);
 check(draftToVoid.status==='void'&&calls.slice(voidRefreshStart).some(call=>call.method==='GET'&&call.path==='/api/invoices'),
   'The Draft filter offers exact retry after refresh even if the source already saved the void');
 await evaluate(`${retryVoid}.click()`);
 await until(`!${invoiceRow(draftToVoid.id)}&&!${voidForm}&&${invoiceStatusFilter}.value==='draft'`);
 const draftWrites=mutableCalls(voidStart);
 check(draftWrites.length===2&&draftWrites.every(call=>call.method==='POST'&&call.path===voidPath(draftToVoid.id)&&call.scopedVoidWrite)&&
   JSON.stringify(draftWrites[0].body)===JSON.stringify(draftWrites[1].body)&&voidAttempts.size===1&&
   JSON.stringify(Object.keys(draftWrites[0].body).sort())===JSON.stringify(bodyFields)&&
   draftWrites[0].body.reason===voidReason&&draftWrites[0].body.voided_on===offsetDate(-1)&&
   draftWrites[0].body.expected_updated_at===originalDraft.updatedAt&&
   JSON.stringify({...draftToVoid,status:'draft',updatedAt:originalDraft.updatedAt,voidedOn:undefined,voidReason:undefined})===JSON.stringify(originalDraft)&&
   JSON.stringify(rows)===JSON.stringify(originalLedger)&&await evaluate(`document.activeElement===${invoiceStatusFilter}`),
   'Exact retry confirms one scoped audited void, preserves invoice amounts, links and ledger evidence, and returns keyboard focus to Draft');
 await setInvoiceStatusFilter('void');
 await until(`!!${voidDetails(draftToVoid.id)}`);
 check(await evaluate(`${voidDetails(draftToVoid.id)}.textContent.includes(${JSON.stringify(voidReason)})&&
   !${voidDetails(draftToVoid.id)}.querySelector('camera')&&
   ${voidDetails(draftToVoid.id)}.querySelector('time')?.getAttribute('datetime')==='${offsetDate(-1)}'&&!${canVoid(draftToVoid.id)}`),
   'The Void filter displays the saved date and reason as text and offers no repeat void');
 await evaluate(`${invoiceRow(draftToVoid.id)}.open=true`);
 await screenshot('invoice-voided-390','[data-invoice-void-history]');

 await setInvoiceStatusFilter('overdue');
 await until(`!!${invoiceRow(sentToVoid.id)}&&${canVoid(sentToVoid.id)}`);
 await openVoid(sentToVoid.id);
 const sentVoidStart=calls.length;
 await setVoidFields({reason:'Synthetic reason for voiding an issued invoice',voidedOn:offsetDate(-17)});
 await validateVoid();
 check(mutableCalls(sentVoidStart).length===0&&sentToVoid.status==='sent',
   'The actual void date cannot precede the recorded issuance date');
 await setVoidFields({voidedOn:chicagoDate});
 await submitVoid();
 await until(`!${invoiceRow(sentToVoid.id)}&&${invoiceStatusFilter}.value==='overdue'`);
 check(sentToVoid.status==='void'&&sentToVoid.issuedOn===offsetDate(-16)&&sentToVoid.projectId===expenseProjectId&&
   mutableCalls(sentVoidStart).length===1&&mutableCalls(sentVoidStart)[0].scopedVoidWrite,
   'An issued invoice exits the active Overdue filter after confirmed void while keeping its recorded issuance and exact job');
 const printedVoids=await evaluate(`(async () => {
   const { invoicePrintableHtml }=await import(${JSON.stringify('/app/js/invoices.js?v='+token)});
   return ${JSON.stringify([sentToVoid,legacyVoid])}.map(invoice=>{
     const printed=new DOMParser().parseFromString(invoicePrintableHtml(invoice,'ChicagoShots'),'text/html');
     return {
       notice:printed.querySelector('.void-notice')?.textContent,
       total:[...printed.querySelectorAll('.grand span')].map(node=>node.textContent),
       reasonVisible:Boolean(invoice.voidReason&&printed.body.textContent.includes(invoice.voidReason)),
     };
   });
 })()`);
 check(printedVoids[0].notice===`Voided on ${chicagoDate} · No payment due`&&
   printedVoids[1].notice==='Voided · No payment due'&&
   printedVoids.every(row=>row.total[0]==='Original total'&&row.total[1]==='$123.45'&&!row.reasonVisible),
   'Printable issued and legacy voids show no payment due and the original amount while the saved internal reason remains private');

 await visit(1440);
 await ready();
 await evaluate("qa.role='member';qa.identity='void-reader';qa.mount()");
 await ready();
 await until(`!!${invoiceRow(switchVoidCandidate.id)}`);
 check(await evaluate(`!${canVoid(switchVoidCandidate.id)}&&!${voidForm}`),
   'An Accounting reader can see a saved invoice without authority to void it');
 await evaluate("qa.role='admin';qa.identity='void-admin';qa.mount()");
 await ready();
 await until(`!!${invoiceRow(faultVoidCandidate.id)}&&${canVoid(faultVoidCandidate.id)}`);
 await openVoid(faultVoidCandidate.id);
 await setVoidFields({reason:'Synthetic stale revision'});
 const staleVoidStart=calls.length;
 faultVoidCandidate.updatedAt=new Date(Date.parse(faultVoidCandidate.updatedAt)+1000).toISOString();
 invoiceVersion++;
 await submitVoid();
 const voidFeedback=regex=>`Array.from(document.querySelectorAll('[data-saved-invoices] [role=alert], [data-saved-invoices] [role=status]'),
   node=>node.textContent).some(text=>${regex}.test(text))`;
 await until(voidFeedback(/changed|refresh/i));
 check(faultVoidCandidate.status==='sent'&&mutableCalls(staleVoidStart).length===1,
   'If the saved revision changes after opening, the original void fails without changing the invoice');

 await visit(1440);
 await ready();
 await until(`!!${invoiceRow(faultVoidCandidate.id)}&&${canVoid(faultVoidCandidate.id)}`);
 await openVoid(faultVoidCandidate.id);
 await setVoidFields({reason:'Synthetic unavailable evidence'});
 const authorityVoidStart=calls.length;
 voidAuthorityUnavailable=true;
 await submitVoid();
 await until(voidFeedback(/verify|verif|unavailable|confirm/i));
 check(faultVoidCandidate.status==='sent'&&mutableCalls(authorityVoidStart).length===1,
   'Unverified payment authority keeps the saved invoice in its original status');
 voidAuthorityUnavailable=false;

 await visit(1440);
 await ready();
 await evaluate("qa.role='admin';qa.identity='void-admin';qa.mount()");
 await ready();
 await until(`!!${invoiceRow(switchVoidCandidate.id)}&&${canVoid(switchVoidCandidate.id)}`);
 await openVoid(switchVoidCandidate.id);
 const switchedVoidReason='Synthetic void reason private to the prior business';
 await setVoidFields({reason:switchedVoidReason});
 await screenshot('confirm-void-1440','[data-finance-invoice-void-form]');
 const switchedVoidStart=calls.length;
 releaseVoid=null;
 holdVoid=true;
 await submitVoid();
 for(let i=0;!releaseVoid&&i<100;i++)await pause(30);
 check(typeof releaseVoid==='function','The verified admin void response is held after the exact saved change');
 await evaluate(`window.dispatchEvent(new Event('pf:business-switch-start'));qa.tenant='${otherTenant}';qa.identity='void-other';qa.mount()`);
 await ready();
 releaseVoid();
 releaseVoid=null;
 await pause(80);
 check(switchVoidCandidate.status==='void'&&mutableCalls(switchedVoidStart).length===1&&
   mutableCalls(switchedVoidStart)[0].path===voidPath(switchVoidCandidate.id)&&mutableCalls(switchedVoidStart)[0].scopedVoidWrite&&
   await evaluate(`!${voidForm}&&!${retryVoid}&&!${invoiceRow(switchVoidCandidate.id)}&&
     !document.body.textContent.includes(${JSON.stringify(switchedVoidReason)})`),
   'An admin can void the exact invoice, and its delayed acknowledgement and private reason stay out of the next business');

 const historicalInvoice={...invoice(),id:'synthetic-paid-missing-issue',number:'QA-STALE-HISTORICAL'};
 invoices.push(historicalInvoice);
 invoiceVersion++;
 await evaluate(`qa.tenant='${tenant}';qa.identity='historical-admin';qa.role='admin';qa.mount()`);
 await ready();
 await until(`!!${invoiceStatusFilter}`);
 await setInvoiceStatusFilter('missing-issue-date');
 await setInvoiceSearchFilter(historicalInvoice.number);
 await until(`!!${issueOpen(historicalInvoice.id)}`);
 await evaluate(`${invoiceRow(historicalInvoice.id)}.open=true;${issueOpen(historicalInvoice.id)}.click()`);
 const actualDate='2026-12-05', staleRevision=historicalInvoice.updatedAt;
 await setIssuedOn(actualDate);
 Object.assign(historicalInvoice,{notes:'Terms updated while the issue date was open.',updatedAt:new Date(Date.parse(staleRevision)+1000).toISOString()});
 const refreshedRevision=historicalInvoice.updatedAt, historicalStart=calls.length;
 invoiceVersion++;
 await submitIssue();
 await until(`${issueForm}?.querySelector('[role=alert]')?.textContent.includes('The saved invoice changed')&&
   ${invoiceRow(historicalInvoice.id)}?.textContent.includes('Terms updated while the issue date was open.')&&
   !${issueForm}.elements.issuedOn.disabled&&document.activeElement===${issueForm}.elements.issuedOn`);
 check(!historicalInvoice.issuedOn&&mutableCalls(historicalStart).length===1&&
   await evaluate(`${issueForm}.elements.issuedOn.value==='${actualDate}'&&${invoiceStatusFilter}.value==='missing-issue-date'`),
   'A stale historical write refreshes the paid invoice and preserves the explicit date for review without resubmitting');
 await submitIssue();
 await until(`document.querySelector('[data-saved-invoices] [role=status]')?.textContent.includes('Issue date recorded for ${historicalInvoice.number}')`);
 const historicalWrites=mutableCalls(historicalStart).map(call=>call.body);
 check(historicalWrites.length===2&&historicalWrites.every(body=>body.mode==='historical'&&body.issued_on===actualDate)&&
   historicalWrites[0].expected_updated_at===staleRevision&&historicalWrites[1].expected_updated_at===refreshedRevision&&
   historicalWrites[0].request_id!==historicalWrites[1].request_id&&historicalInvoice.status==='paid'&&
   historicalInvoice.issuedOn===actualDate&&historicalInvoice.notes==='Terms updated while the issue date was open.',
   'Deliberate resubmission uses a fresh revision and request ID, preserves paid status and terms, and records the known date');

 check(blocked.length===0&&errors.length===0,'No external requests or execution errors');console.log(JSON.stringify({ok:true,checks,artifacts,syntheticOnly:true,providerRequests:0,realLedgerWrites:0,payments:0}));
}catch(error){
 if(cdp)try{await screenshot('failure');}catch{}
 if(errors.length||blocked.length)console.error(JSON.stringify({errors,blocked}));
 throw error;
}finally{releaseReceiptFile?.();releaseDraftEdit?.();releaseRecordedPayment?.();releaseExpense?.();releaseProjectLink?.();releaseInvoiceLink?.();releaseVoid?.();cdp?.close();browser?.kill();server.close();}
