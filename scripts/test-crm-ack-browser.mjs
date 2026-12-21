import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Real CRM rendering, org API client and production CSS. Only the store and
// unrelated workspace adapters are synthetic. Fresh owned hidden Chrome;
// loopback HTTP, CSP and CDP deny every provider or external request.
const root = fileURLToPath(new URL('../', import.meta.url));
const artifacts = path.join(root, 'tmp', 'crm-ack-browser', new Date().toISOString().replace(/[:.]/gu, '-'));
const chrome = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find(existsSync);
assert.ok(chrome, 'An owned hidden Chrome is required.'); mkdirSync(artifacts, { recursive: true });
const orgA = 'synthetic-org-A', orgB = 'synthetic-org-B', followId = 'follow-1', stamp = '2026-12-05T01:00:00.000Z';
const historyTenant = 'client-chicagoshots', historyFirst = '0afcabb0-1a92-410d-b02f-d0c940771ab0', historySecond = '0afcabb0-1a92-410d-b02f-d0c940771ab1';
const mobileHistoryCase = 'client-history-390', desktopHistoryCase = 'client-history-finance-1440';
const financedHistoryCases = new Set([mobileHistoryCase, desktopHistoryCase]);
const completionPath = '/api/business-workspaces/projects/completed';
const startProjectPath = '/api/business-workspaces/projects/start';
const importPreviewPath = '/orgs/' + historyTenant + '/crm/contacts/import/preview';
const importApplyPath = '/orgs/' + historyTenant + '/crm/contacts/import/apply';
const historyReceiptId = '0afcabb0-1a92-410d-b02f-d0c940771ab2', historyReceiptPath = '/api/finance/transactions/payment-briar/receipt/file';
const historyReceiptContent = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const historyReceiptBytes = Buffer.from(historyReceiptContent, 'base64');
const historyReceiptAttachment = { fileName: 'Briar payment proof.png', mediaType: 'image/png',
  byteLength: historyReceiptBytes.length, sha256: createHash('sha256').update(historyReceiptBytes).digest('hex') };
const documents = new Map(), requests = [], external = [], serverErrors = [], layouts = [];
let origin, browser, cdp, checks = 0;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const check = (condition, label) => { assert.ok(condition, label); checks++; };
const clone = value => structuredClone(value);
function savedContact(id, ws, patch = {}) {
  return { id, ws, name: id === followId ? 'Saved follow-up person' : id === 'client-1' ? 'Saved active client' : 'Saved new prospect', company: 'Synthetic company', organization: 'Synthetic company', email: id + '@example.test', phone: '', status: 'follow-up', type: 'prospect', value: 750, next: 'Original saved next step', nextStep: 'Original saved next step', notes: 'Original saved notes', source: 'Synthetic fixture', website: '', avatarUrl: '', socials: {}, tags: ['lane:synthetic', 'consent:unknown'], fitScore: null, qualification: [], outreach: '', crmStage: 'Follow-up', due: new Date(Date.now() - 86400000).toISOString(), lastTouch: '', createdAt: stamp, updatedAt: stamp, ...patch };
}
function doc(key) {
  if (!documents.has(key)) documents.set(key, { tenants: new Map([[orgA, [savedContact(followId, orgA), savedContact('lead-new', orgA, { status: 'new', due: '', crmStage: 'Prospect' }), savedContact('client-1', orgA, { status: 'won', type: 'client', crmStage: 'Active Client' })]], [orgB, [savedContact('other-1', orgB, { name: 'Different organization person' })]]]), next: null, held: [] });
  const fixture = documents.get(key);
  if (!fixture.tenants.has(historyTenant)) fixture.tenants.set(historyTenant, [
    savedContact(followId, historyTenant),
    savedContact(historyFirst, historyTenant, {name:'Aurora client',company:'Aurora Media',organization:'Aurora Media',status:'won',type:'client'}),
    savedContact(historySecond, historyTenant, {name:'Briar client',company:'Briar Sports',organization:'Briar Sports',status:'won',type:'client'}),
  ]);
  if (key?.startsWith('client-pitch-') && !fixture.tenants.get(historyTenant).some(contact => contact.id === 'pitch-team')) {
    fixture.tenants.get(historyTenant).push(
      savedContact('pitch-team', historyTenant, { name: 'Synthetic Sports League', company: 'Synthetic Sports League', organization: 'Synthetic Sports League',
        status: 'new', crmStage: 'Prospect', tags: ['lane:sports-fitness'], notes: 'PRIVATE buyer research marker' }),
      savedContact('pitch-company', historyTenant, { name: 'Alex Editor', company: 'Synthetic Events', organization: 'Synthetic Events',
        status: 'follow-up', due: '', tags: ['lane:events-hospitality'], notes: 'PRIVATE event research marker' })
    );
  }
  return fixture;
}
const storeStub = `
export const store=qa.store,ctx={get session(){return qa.identity}},session={token:()=>qa.token,get:()=>qa.native};
export const currentWs=()=>qa.tenant,currentTenantId=()=>qa.tenant,visible=rows=>rows.filter(row=>row.ws===qa.tenant),isAdmin=()=>qa.identity.role==='admin',isOwnerOperator=()=>false,isLocalDevHost=()=>false;
export const wsName=id=>id===${JSON.stringify(orgA)}?'Synthetic organization A':'Synthetic organization B';
export const uid=prefix=>prefix+'-synthetic-'+(++qa.sequence),pushActivity=(who,text,ws=qa.tenant)=>{qa.store.state.activity.unshift({who,text,ws,at:new Date().toISOString()});qa.activityWrites.push({who,text,ws})};
export const friendlyBackendError=(_status,error)=>typeof error==='string'?error:'Synthetic request failed';
export const workspaceStorageGetItem=key=>qa.storage[qa.tenant+':'+key]??null,workspaceStorageSetItem=(key,value)=>{qa.storage[qa.tenant+':'+key]=value};
export const fmtMoney=value=>'$'+Number(value||0).toLocaleString(),fmtDate=value=>new Date(value).toLocaleDateString(),fmtDateTime=value=>new Date(value).toLocaleString(),ago=()=> 'recently',daysUntil=value=>Math.ceil((Date.parse(value)-Date.now())/86400000),statusLabel=value=>String(value||'').replace(/-/g,' ');
export const PACKAGES=[{id:'core',name:'Synthetic package',price:1500}],RETAINERS=[],FINANCE_CATEGORIES=[],FINANCE_CONNECTORS=[],MEMORY_CATEGORY_LABELS={},MEMORY_RETENTION_DAYS=30,CHAT_HISTORY_RETENTION_DAYS=10;
export const resolveApproval=()=>{},moneyView=()=>({}),addMemory=()=>{},toggleMemoryRemember=()=>{},forgetMemory=()=>{},forgetChatHistory=()=>{},memoryStats=()=>({}),memoryRetention=()=>'',chatHistoryStats=()=>({}),chatHistoryRetention=()=>'';
`;
const adapters = new Map([
  ['/app/js/proposalpipeline.js', `export const proposalServerAvailable=()=>false,loadProposals=async()=>({ok:true,document:{proposals:[]}}),createProposal=async()=>{throw Error('Unexpected proposal write')},updateProposal=createProposal,deleteProposal=createProposal,createChicagoShotsQuoteClient=()=>{throw Error('Unexpected quote client')},sameQuoteProjectSource=createChicagoShotsQuoteClient;`],
  ['/app/js/approvalpipeline.js', `export const approvalServerAvailable=()=>false,loadWorkspaceApprovals=async()=>({ok:true,document:{approvals:[]}}),createWorkspaceApproval=async()=>{throw Error('Unexpected approval write')},decideWorkspaceApproval=createWorkspaceApproval,deleteWorkspaceApproval=createWorkspaceApproval;`],
  ['/app/js/production-core.js', `export const mountProductionCorePanel=()=>{throw Error('Unexpected production panel')};`],
  ['/app/js/connection-center.js', `export const getEmailConnectionSnapshot=async()=>({state:'available',provider:'Synthetic inbox',message:'Synthetic native source only',sendReady:false,trackingReady:false,replySyncReady:false});`],
]);
function html(key) {
  const opensLeads = key.startsWith('client-pitch-') || key.startsWith('client-import-');
  const initialTenant = key.startsWith('client-history-') || opensLeads ? historyTenant : orgA;
  const initialView = opensLeads ? 'leads' : initialTenant === historyTenant ? 'clients' : 'followups';
  return `<!doctype html><html lang="en" data-command-os="2040" data-business="${initialTenant}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${['phantom', 'command-os', 'business-workspaces', 'enterprise-workspace', 'workspace-mobile-integrity'].map(name => `<link rel="stylesheet" href="/app/${name}.css">`).join('')}<style>body{margin:0;background:#0b121b;display:block!important;overflow:visible!important;height:auto!important;min-height:100vh!important}main{box-sizing:border-box;min-width:0;max-width:1600px;width:100%;margin:auto;padding:14px}</style></head><body><main id="mount"></main><script>
window.qa={key:${JSON.stringify(key)},tenant:${JSON.stringify(initialTenant)},token:'synthetic-crm-token-A',sequence:0,storage:{[${JSON.stringify(initialTenant + ':pf.relationships.view.v1')} ]:${JSON.stringify(initialView)}},signals:[],activityWrites:[],saves:[],routes:[]};
qa.identity={database:true,orgId:qa.tenant,orgRole:'owner',role:'admin',userId:'synthetic-owner',sessionId:'synthetic-crm-session-A',memberships:[{orgId:qa.tenant,orgName:'Synthetic organization A'}]};qa.native=structuredClone(qa.identity);
qa.store={state:{leads:[],activity:[],crmSettings:{},communications:[],proposals:[],approvals:[],bookings:[],reviews:[],workspaces:[{id:qa.tenant,name:'Synthetic organization A'}]},save(){qa.saves.push({tenant:qa.tenant,leads:structuredClone(this.state.leads),activity:structuredClone(this.state.activity)})}};
const fetchNative=window.fetch.bind(window);window.fetch=(url,options={})=>{qa.signals.push({url:String(url),signal:options.signal});return fetchNative(url,{...options,headers:{...options.headers,'x-fixture-case':qa.key}})};
</script><script type="module">
import {WORKSPACE_DEFS} from '/app/js/workspaces.js';
qa.render=()=>WORKSPACE_DEFS.leads.render(document.querySelector('#mount'),qa.render);qa.render();qa.ready=true;
qa.switch=(kind)=>{window.dispatchEvent(new Event(kind==='org'?'pf:business-switch-start':'pf:session-change'));if(kind==='org')qa.tenant=${JSON.stringify(orgB)};qa.identity={...qa.identity,orgId:qa.tenant,sessionId:'synthetic-crm-session-B'};qa.native=structuredClone(qa.identity);qa.token='synthetic-crm-token-B';qa.render()};
</script></body></html>`;
}
function applyPatch(saved, body) {
  const updated = { ...saved, ...clone(body), updatedAt: new Date().toISOString() };
  for (const [wire, view] of [['organization', 'company'], ['nextStep', 'next'], ['dueAt', 'due'], ['lastTouchAt', 'lastTouch']]) if (Object.hasOwn(body, wire)) updated[view] = body[wire] || '';
  return updated;
}
const server = createServer((request, response) => { void (async () => {
  const url = new URL(request.url, origin);
  const json = (status, value) => { if (!response.destroyed) { response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.end(JSON.stringify(value)); } };
  if (url.pathname === '/qa') { const key = url.searchParams.get('case'); doc(key); response.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'", 'referrer-policy': 'no-referrer' }); response.end(html(key)); return; }
  if (url.pathname === '/app/js/store.js' || adapters.has(url.pathname)) { response.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }); response.end(url.pathname === '/app/js/store.js' ? storeStub : adapters.get(url.pathname)); return; }
  if (url.pathname.startsWith('/app/')) {
    const target = path.resolve(root, '.' + decodeURIComponent(url.pathname)); if (!target.startsWith(path.join(root, 'app') + path.sep)) return json(403, {});
    try { assert.ok(statSync(target).isFile()); response.writeHead(200, { 'content-type': target.endsWith('.js') ? 'text/javascript' : target.endsWith('.woff2') ? 'font/woff2' : 'text/css', 'cache-control': 'no-store' }); response.end(readFileSync(target)); } catch { json(404, {}); } return;
  }
  if (url.pathname === '/favicon.ico') { response.writeHead(204); response.end(); return; }
  const key = request.headers['x-fixture-case'], data = doc(key), receiptFile = url.pathname === historyReceiptPath;
  const tenant = receiptFile ? url.searchParams.get('tenant_id') : request.headers['x-phantomforce-business']; let raw = '';
  for await (const chunk of request) { raw += chunk; assert.ok(raw.length <= 65536, 'Synthetic CRM request is bounded.'); }
  const body = raw ? JSON.parse(raw) : undefined; requests.push({ key, tenant, method: request.method, path: url.pathname, body });
  if (receiptFile) {
    assert.equal(request.method, 'GET');
    assert.equal(request.headers.authorization, 'Bearer synthetic-crm-token-A');
    assert.deepEqual([...url.searchParams.entries()], [['tenant_id', historyTenant], ['receipt_id', historyReceiptId]]);
    const finish = () => {
      if (response.destroyed) return;
      response.writeHead(200, { 'content-type': historyReceiptAttachment.mediaType, 'content-length': historyReceiptBytes.length,
        'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' });
      response.end(historyReceiptBytes);
    };
    if (data.holdReceiptFile) { data.holdReceiptFile = false; data.held.push(finish); return; }
    finish(); return;
  }
  assert.ok([orgA, orgB, historyTenant].includes(tenant), 'All native requests carry the current fixture organization.'); assert.ok(request.headers['x-phantomforce-session']);
  if (url.pathname === completionPath) {
    assert.equal(request.method, 'POST');
    assert.equal(tenant, historyTenant);
    assert.equal(request.headers.authorization, 'Bearer synthetic-crm-token-A');
    assert.equal(body.tenant_id, tenant);
    assert.deepEqual(Object.keys(body).sort(), ['client_contact_id', 'completed_on', 'notes', 'request_id', 'tenant_id', 'title']);
    assert.match(body.request_id, /^[0-9a-f-]{36}$/u);
    const client = data.tenants.get(tenant).find(contact => contact.id === body.client_contact_id && contact.type === 'client');
    assert.ok(client, 'The submitted contact must be a saved client in the exact fixture workspace.');
    const attempts = data.completedWork ??= new Map();
    const existing = attempts.get(body.request_id);
    if (existing) {
      if (JSON.stringify(existing.body) !== JSON.stringify(body)) return json(409, { ok:false, error:'Synthetic request details changed' });
      return json(200, { ok:true, tenant_id:tenant, record:existing.record, created:false });
    }
    const record = { id:randomUUID(), tenantId:tenant, businessId:tenant, ws:tenant, kind:'project', status:'complete', version:1,
      title:body.title, notes:body.notes, completedOn:body.completed_on, clientContactId:client.id,
      customer:client.organization || client.name, due:'', createdAt:stamp, updatedAt:stamp, updatedBy:'synthetic-owner', metadata:{} };
    attempts.set(body.request_id, { body, record });
    if (data.loseCompletionResponse) {
      data.loseCompletionResponse = false;
      return json(503, { ok:false, error:'Synthetic save response unavailable' });
    }
    const finish = () => json(200, { ok:true, tenant_id:tenant, record, created:true });
    if (data.holdCompletion) { data.holdCompletion = false; data.held.push(finish); return; }
    finish(); return;
  }
  if (url.pathname === startProjectPath) {
    assert.equal(request.method, 'POST');
    assert.equal(tenant, historyTenant);
    assert.equal(request.headers.authorization, 'Bearer synthetic-crm-token-A');
    assert.equal(request.headers['x-phantomforce-session'], 'synthetic-crm-session-A');
    assert.equal(body.tenant_id, tenant);
    const required = ['client_contact_id', 'request_id', 'tenant_id', 'title'];
    const allowed = [...required, 'due_on', 'notes'];
    assert.ok(required.every(field => Object.hasOwn(body, field)) && Object.keys(body).every(field => allowed.includes(field)));
    assert.match(body.request_id, /^[0-9a-f-]{36}$/u);
    assert.ok(body.due_on == null || /^\d{4}-\d{2}-\d{2}$/u.test(body.due_on));
    const client = data.tenants.get(tenant).find(contact => contact.id === body.client_contact_id && contact.type === 'client' && contact.status === 'won');
    assert.ok(client, 'Starting work must use a saved active client from this exact workspace.');
    const attempts = data.startedProjects ??= new Map();
    const existing = attempts.get(body.request_id);
    if (existing) {
      if (JSON.stringify(existing.body) !== JSON.stringify(body)) return json(409, { ok:false, error:'Synthetic request details changed' });
      if (data.wrongStartAcknowledgment) {
        data.wrongStartAcknowledgment = false;
        return json(200, { ok:true, tenant_id:tenant, record:{ ...existing.record, clientContactId:historyFirst }, created:false });
      }
      return json(200, { ok:true, tenant_id:tenant, record:existing.record, created:false });
    }
    const record = { id:randomUUID(), tenantId:tenant, businessId:tenant, ws:tenant, kind:'project', status:'briefing', version:1,
      title:body.title, notes:body.notes ?? '', clientContactId:client.id, customer:client.organization || client.name,
      due:body.due_on ?? '', createdAt:stamp, updatedAt:stamp, updatedBy:'synthetic-owner', metadata:{} };
    attempts.set(body.request_id, { body, record });
    if (data.loseStartResponse) {
      const status = data.loseStartResponse;
      data.loseStartResponse = false;
      return json(status, { ok:false, error:'Synthetic project response unavailable' });
    }
    const finish = () => json(200, { ok:true, tenant_id:tenant, record, created:true });
    if (data.holdStart) { data.holdStart = false; data.held.push(finish); return; }
    finish(); return;
  }
  if (url.pathname === '/api/workforce/actions' && request.method === 'GET') return json(200, { ok: true, tenant_id: tenant, actions: [] });
  if (url.pathname === '/api/business-workspaces/chicagoshots-sources/contacts' && request.method === 'GET') {
    assert.equal(tenant, historyTenant);
    return json(200, { ok: true, tenant_id: tenant, canManage: true,
      source: { id: 'nexprospex', kind: 'sqlite', valueBasis: 'legacy_estimate', snapshotId: 'c'.repeat(64), readOnly: true, observedAt: stamp },
      summary: { contactsTotal: 0, organizationsTotal: 0, sourceConfidenceCount: 0, estimatedPipelineValue: 0 },
      counts: { total: 0, matched: 0, offset: 0, returned: 0, nextOffset: null }, contacts: [] });
  }
  if (url.pathname === `/orgs/${tenant}/crm` && request.method === 'GET') {
    const result = { ok: true, contacts: clone(data.tenants.get(tenant)), settings: { dailyPullTarget: 5, sourceMode: 'manual', brain: { crmPreferences: { followUpDays: 3 } } }, autopilot: { state: 'paused', blockers: ['Synthetic inbox not connected'], outcomes: {} } };
    if (data.holdRead) { data.holdRead = false; data.held.push(() => json(200, result)); return; }
    return json(200, result);
  }
  if (url.pathname.endsWith('/business-history')) {
    const [, prefix, orgId, crm, contacts, contactId] = url.pathname.split('/');
    assert.equal(request.method, 'GET'); assert.equal(orgId, tenant);
    assert.deepEqual([prefix, crm, contacts], ['orgs', 'crm', 'contacts']);
    assert.ok(data.tenants.get(tenant).some(contact => contact.id === contactId));
    const second = contactId === historySecond;
    const partial = data.historyPartial === true;
    const costsVerified = !partial && !data.historyCostsUnavailable;
    const finance = financedHistoryCases.has(key) ? {
      through: '2026-12-12',
      coverage: { invoices:true, payments:!partial, costs:costsVerified },
      totals: second ? [
        { currency:'EUR', billedMinor:12099, collectedMinor:partial?null:0, outstandingMinor:partial?null:12099, costMinor:costsVerified?1000:null, netCashMinor:costsVerified?-1000:null },
        { currency:'USD', billedMinor:20000, collectedMinor:partial?null:5000, outstandingMinor:partial?null:15000, costMinor:costsVerified?11000:null, netCashMinor:costsVerified?-6000:null },
      ] : [{ currency:'CAD', billedMinor:912345, collectedMinor:partial?null:0, outstandingMinor:partial?null:912345,
        costMinor:costsVerified?0:null, netCashMinor:costsVerified?0:null }],
    } : undefined;
    const history = {
      ok: true, tenant_id: data.historyForeign ? orgB : tenant, contactId,
      ...(finance ? { finance } : {}),
      projects: [...(data.startedProjects?.values() || []), ...(data.completedWork?.values() || [])]
        .map(entry => entry.record).filter(row => row.clientContactId === contactId)
        .map(({ id, title, status, completedOn, due }) => ({ id, title, status, completedOn:completedOn ?? null, due:due || null }))
        .concat({id:second?'project-briar':'project-aurora',title:second?'Briar completed shoot':'Aurora private shoot',status:'complete',due:null,completedOn:'2026-12-09'}),
      invoices: second ? [{id:'invoice-briar',number:'INV-BRIAR',issueDate:'2026-12-09',dueDate:'2026-12-18',status:'sent',currency:'USD',
        totalMinor:20000,matchedMinor:partial?null:5000,balanceMinor:partial?null:15000,
        payments:partial?null:[{id:'payment-briar',date:'2026-12-10',amountMinor:5000,receipt:{
          id:historyReceiptId,reference:'Synthetic Briar proof',url:'https://example.test/briar-proof',attachment:historyReceiptAttachment,
        }}],
      }] : [],
    };
    if (finance && second && !data.historyHideLegacyInvoice) history.invoices.push({
      id:'invoice-briar-legacy', number:'INV-BRIAR-LEGACY', issueDate:'2026-12-08', dueDate:'2026-12-18', status:'sent', currency:'EUR',
      totalMinor:12099, matchedMinor:partial?null:0, balanceMinor:partial?null:12099, payments:partial?null:[],
      linkedViaProject:true, linkedProjectId:'project-briar',
    });
    if (finance && !second) history.invoices.push({
      id:'invoice-aurora', number:'INV-AURORA', issueDate:'2026-12-09', dueDate:'2026-12-18', status:'sent', currency:'CAD',
      totalMinor:912345, matchedMinor:partial?null:0, balanceMinor:partial?null:912345, payments:partial?null:[],
    });
    if (data.historyHold === contactId) { data.historyHold = null; data.held.push(() => json(200, history)); return; }
    return json(200, history);
  }
  if (url.pathname === importPreviewPath || url.pathname === importApplyPath) {
    assert.equal(request.method, 'POST');
    assert.equal(tenant, historyTenant);
    assert.ok(key.startsWith('client-import-'));
    assert.equal(request.headers.authorization, 'Bearer synthetic-crm-token-A');
    assert.equal(request.headers['x-phantomforce-session'], 'synthetic-crm-session-A');
    const contacts = data.tenants.get(tenant);
    const preview = url.pathname === importPreviewPath;
    assert.deepEqual(Object.keys(body).sort(), preview ? ['rows'] : ['planId', 'rows']);
    assert.equal(body.rows.length, 4);
    const identity = row => [row.name.trim().toLowerCase(), row.organization.trim().toLowerCase()].join('|');
    const seen = new Set();
    const rows = body.rows.map(({ name, organization }) => {
      const candidate = identity({ name, organization });
      const status = seen.has(candidate) ? 'duplicate' : contacts.some(contact => identity(contact) === candidate) ? 'existing' : 'new';
      seen.add(candidate);
      return { name, organization, status };
    });
    const planId = createHash('sha256').update(JSON.stringify({ rows: body.rows, statuses: rows.map(row => row.status) })).digest('hex');
    if (preview) {
      assert.ok(body.rows.every(row => row.status === 'new' && row.type === 'prospect' && row.tags.includes('consent:unknown')));
      return json(200, { ok: true, tenant_id: 'client-chicagoshots', planId, rows });
    }
    if (data.addContactBeforeImport) {
      data.addContactBeforeImport = false;
      contacts.push(applyPatch(savedContact('concurrent-import', tenant), body.rows[0]));
      return json(409, { ok: false, code: 'CRM_IMPORT_STALE', error: 'This import preview is out of date. Refresh it before importing.' });
    }
    assert.equal(body.planId, planId, 'Apply uses an exact current preview of the same rows.');
    const finish = () => {
      const accepted = body.rows.filter((_, index) => rows[index].status === 'new');
      for (const row of accepted) contacts.push(applyPatch(savedContact(randomUUID(), tenant), row));
      json(200, { ok: true, tenant_id: 'client-chicagoshots', created: accepted.length, skipped: rows.length - accepted.length });
    };
    if (data.holdImportApply) { data.holdImportApply = false; data.held.push(finish); return; }
    finish(); return;
  }
  if (url.pathname === `/orgs/${tenant}/crm/contacts` && request.method === 'POST') {
    const next = data.next || {}; data.next = null;
    const finish = () => {
      let created;
      if (!next.status || next.status === 200 || next.commitOnFailure) { created = applyPatch(savedContact('created-' + (data.created = (data.created || 0) + 1), tenant, { status: 'new', due: '', next: '', nextStep: '' }), body); data.tenants.get(tenant).push(created); }
      return next.status && next.status !== 200 ? json(next.status, { ok: false, error: 'Synthetic create response unavailable' }) : json(200, { ok: true, contact: created });
    };
    if (next.hold) { data.held.push(finish); return; } finish(); return;
  }
  const match = /^\/orgs\/([^/]+)\/crm\/contacts\/([^/]+)$/u.exec(url.pathname);
  assert.ok(match && request.method === 'PATCH', 'Only explicit CRM PATCH mutations are exercised.'); assert.equal(match[1], tenant);
  const id = decodeURIComponent(match[2]), rows = data.tenants.get(tenant), index = rows.findIndex(row => row.id === id); assert.ok(index >= 0, 'The exact contact belongs to the requested organization.');
  const next = data.next || {}; data.next = null;
  const finish = () => {
    if (next.status && next.status !== 200) return json(next.status, { ok: false, error: 'Synthetic CRM save unavailable' });
    const updated = applyPatch(rows[index], body); rows[index] = updated;
    return json(200, { ok: true, contact: next.foreign ? { ...updated, ws: orgB } : updated });
  };
  if (next.hold) { data.held.push(finish); return; } finish();
})().catch(error => { serverErrors.push(error.message); if (!response.headersSent) response.writeHead(500); response.end(); }); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); origin = `http://127.0.0.1:${server.address().port}`;
function connect(url) {
  const socket = new WebSocket(url), calls = new Map(), interceptions = new Set(), errors = [], protocol = []; let sequence = 0;
  const opened = new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  async function send(method, params = {}) { await opened; return new Promise((resolve, reject) => { const id = ++sequence, timer = setTimeout(() => { calls.delete(id); reject(Error('Owned browser command timed out: ' + method)); }, 20000); calls.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params })); }); }
  socket.addEventListener('message', event => {
    const message = JSON.parse(String(event.data));
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === 'Fetch.requestPaused') {
      const value = message.params, allowed = value.request.url.startsWith(origin + '/') || value.request.url === 'about:blank' || value.request.url.startsWith('data:'); if (!allowed) external.push(value.request.url);
      const task = send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed ? { requestId: value.requestId } : { requestId: value.requestId, errorReason: 'BlockedByClient' }).catch(error => { if (!(error.code === -32602 && error.message === 'Invalid InterceptionId.')) protocol.push(error); }).finally(() => interceptions.delete(task)); interceptions.add(task);
    }
    const call = calls.get(message.id); if (call) { calls.delete(message.id); clearTimeout(call.timer); message.error ? call.reject(Object.assign(Error(message.error.message), { code: message.error.code })) : call.resolve(message.result); }
  });
  return { send, errors, async settle() { while (interceptions.size) await Promise.all([...interceptions]); if (protocol.length) throw protocol[0]; }, close() { socket.close(); } };
}
async function evaluate(expression) { const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result?.value; }
async function until(expression, label) { for (let i = 0; i < 150; i++) { if (await evaluate(`Boolean(${expression})`)) return; await pause(35); } throw Error(label || expression); }
const callsFor = key => requests.filter(row => row.key === key), patches = key => callsFor(key).filter(row => row.method === 'PATCH');
async function held(key) { for (let i = 0; i < 120; i++) { if (doc(key).held.length) return; await pause(20); } throw Error('Synthetic held PATCH did not start: ' + key); }
async function release(key) { for (const finish of doc(key).held.splice(0)) finish(); await until('!document.querySelector("[aria-busy=true]")', 'CRM mutation remained busy.'); }
async function visit(width, key) { await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: width < 700 }); await cdp.send('Page.navigate', { url: origin + '/qa?case=' + encodeURIComponent(key) }); await until('window.qa?.ready&&qa.store.state.leads.some(row=>row.id==="follow-1")&&(document.querySelector(".crm-mail-status.is-available")||document.querySelector("[data-client-directory-search]")||document.querySelector("[data-crm-search]"))', 'Actual CRM did not mount and hydrate native contacts.'); }
async function click(selector) {
  const point = await evaluate(`(()=>{const node=document.querySelector(${JSON.stringify(selector)});if(!node||node.disabled)throw Error('Unavailable control: '+${JSON.stringify(selector)});node.scrollIntoView({block:'center'});const r=node.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,hit=document.elementFromPoint(x,y);if(!r.width||!r.height||!(node===hit||node.contains(hit)))throw Error('Control not hit-testable: '+${JSON.stringify(selector)});return{x,y}})()`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 }); await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
}
async function change(selector, value, event = 'change') { await evaluate(`(()=>{const node=document.querySelector(${JSON.stringify(selector)});if(!node||node.disabled)throw Error('Unavailable field: '+${JSON.stringify(selector)});node.focus();node.value=${JSON.stringify(value)};node.dispatchEvent(new Event(${JSON.stringify(event)},{bubbles:true}))})()`); }
const saved = () => evaluate('structuredClone(qa.store.state.leads.find(row=>row.id==="follow-1"))');
async function capture(label) {
  await evaluate('window.scrollTo(0,0)'); const layout = await evaluate('({width:innerWidth,scrollWidth:document.documentElement.scrollWidth})'); check(layout.scrollWidth <= layout.width + 1, label + ' has no page overflow.');
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); writeFileSync(path.join(artifacts, label + '.png'), Buffer.from(shot.data, 'base64')); layouts.push({ label, ...layout });
}

try {
  const profile = path.join(artifacts, 'owned-profile'); mkdirSync(profile); browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*', '--user-data-dir=' + profile, '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--no-first-run', '--no-default-browser-check', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort'); for (let i = 0; i < 100 && !existsSync(portFile); i++) await pause(60); check(existsSync(portFile), 'Fresh owned hidden Chrome starts.');
  const debug = 'http://127.0.0.1:' + readFileSync(portFile, 'utf8').split('\n')[0], target = await fetch(debug + '/json/new?about:blank', { method: 'PUT' }).then(response => response.json()); cdp = connect(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }); await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  for (const width of [320, 390, 1440]) {
    const key = 'journey-' + width; await visit(width, key); check(callsFor(key).some(row => row.path === `/orgs/${orgA}/crm` && row.method === 'GET') && patches(key).length === 0, width + ' hydrates actual saved contacts without a write.'); await capture('followups-' + width);
    let before = await saved(), activities = await evaluate('qa.activityWrites.length'); doc(key).next = { hold: true };
    await evaluate('qa.capturedDone=document.querySelector("[data-act=done-followup][data-id=follow-1]")'); await click('[data-act="done-followup"][data-id="follow-1"]'); await held(key);
    check(JSON.stringify(await saved()) === JSON.stringify(before) && await evaluate('qa.activityWrites.length') === activities, width + ' a pending completed touch changes no saved field or activity.');
    check(await evaluate('document.querySelector("[data-act=done-followup][data-id=follow-1]").disabled'), width + ' pending touch disables the affected contact controls.'); await evaluate('qa.capturedDone.click()'); await pause(30); check(patches(key).length === 1, width + ' a captured repeated touch cannot create a second PATCH.');
    const touchBody = patches(key)[0].body; check(Object.keys(touchBody).sort().join(',') === 'dueAt,lastTouchAt,nextStep,status' && Number.isFinite(Date.parse(touchBody.lastTouchAt)), width + ' touch sends only its intended lifecycle fields.'); await release(key);
    await until('qa.store.state.leads.find(row=>row.id==="follow-1").lastTouch', 'Touch ACK was not applied.'); check((await saved()).lastTouch === touchBody.lastTouchAt && await evaluate('qa.activityWrites.length') === activities + 1, width + ' matching touch ACK commits fields and activity once.');
    before = await saved(); activities = await evaluate('qa.activityWrites.length'); doc(key).next = { hold: true, status: 503 }; await click('[data-act="snooze-followup"][data-id="follow-1"]'); await held(key);
    const snooze = patches(key).at(-1).body; check(Object.keys(snooze).join(',') === 'dueAt' && JSON.stringify(await saved()) === JSON.stringify(before), width + ' snooze sends a partial due-date patch and waits for ACK.'); await release(key); await until('document.querySelector("[data-crm-retry]")', 'Failed snooze did not retain a retry.');
    check(JSON.stringify(await saved()) === JSON.stringify(before) && await evaluate('qa.activityWrites.length') === activities, width + ' failed snooze preserves saved state and activity.');
    const count = patches(key).length; doc(key).next = { hold: true }; await click('[data-crm-retry]'); await held(key); check(patches(key).length === count + 1 && JSON.stringify(patches(key).at(-1).body) === JSON.stringify(snooze), width + ' explicit retry reuses the exact retained partial change.'); await release(key); await until('!document.querySelector("[data-crm-retry]")', 'Successful retry did not clear its error.');
    check((await saved()).due === snooze.dueAt && await evaluate('qa.activityWrites.length') === activities + 1, width + ' acknowledged retry applies one snooze and one activity record.');
    before = await saved(); doc(key).next = { hold: true }; await change('[data-follow-consent="follow-1"]', 'opt-in'); await held(key);
    check(JSON.stringify(await saved()) === JSON.stringify(before) && await evaluate('document.querySelector("[data-follow-consent=follow-1]").value==="unknown"&&document.querySelector("[data-follow-consent=follow-1]").disabled'), width + ' permission stays at its saved value until the native acknowledgement.');
    const consent = patches(key).at(-1).body; check(Object.keys(consent).join(',') === 'tags' && consent.tags.join(',') === 'lane:synthetic,consent:opt-in', width + ' permission updates only its tags and preserves unrelated tags.'); await release(key); await until('document.querySelector("[data-follow-consent=follow-1]").value==="opt-in"', 'Permission ACK was not rendered.');
    await click('[data-relationship-tab="leads"]'); await click('[data-act="select"][data-id="follow-1"]'); await click('[data-act="edit"][data-id="follow-1"]');
    await change('[data-crm-contact-form] [name="name"]', 'Retained synthetic edited name', 'input'); await change('[data-crm-contact-form] [name="notes"]', 'Typed notes retained after native validation failure', 'input');
    await evaluate('qa.oldForm=document.querySelector("[data-crm-contact-form]");const field=qa.oldForm.querySelector("[name=name]");field.focus();field.setSelectionRange(3,8)'); doc(key).next = { hold: true, status: 400 }; before = await saved(); activities = await evaluate('qa.activityWrites.length');
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }); await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); await held(key);
    check(JSON.stringify(await saved()) === JSON.stringify(before) && await evaluate('qa.activityWrites.length') === activities, width + ' editor submit leaves saved contact and activity unchanged while pending.');
    const editCount = patches(key).length; await evaluate('qa.oldForm.dispatchEvent(new SubmitEvent("submit",{bubbles:true,cancelable:true}))'); await pause(20); check(patches(key).length === editCount, width + ' repeated form submission cannot duplicate its pending PATCH.'); await release(key); await until('document.querySelector("[data-crm-retry]")', 'Failed editor did not retain a retry.');
    check(await evaluate('document.querySelector("[data-crm-contact-form] [name=name]").value==="Retained synthetic edited name"&&document.querySelector("[data-crm-contact-form] [name=notes]").value==="Typed notes retained after native validation failure"'), width + ' native failure retains all typed editor fields.');
    check(await evaluate('document.activeElement.name==="name"&&document.activeElement.selectionStart===3&&document.activeElement.selectionEnd===8'), width + ' failed save restores the actual focused field and caret selection.'); await capture('retained-editor-' + width);
    await click('[data-crm-retry]'); await until('!document.querySelector("[data-crm-contact-form]")', 'Acknowledged edit did not close its form.'); check((await saved()).name === 'Retained synthetic edited name' && await evaluate('qa.activityWrites.length') === activities + 1, width + ' retry commits the retained edit only after ACK.');
  }
  for (const width of [390, 1440]) {
    const key = 'client-pitch-' + width;
    await visit(width, key);
    await until('document.querySelector("[data-studio-source-count]")&&qa.store.state.leads.some(row=>row.id==="pitch-team")');
    await evaluate(`qa.clipboardWrites=[];
      Object.defineProperty(navigator,'clipboard',{ configurable:true,
        value:{writeText:async text=>{if(qa.rejectClipboard)throw new Error('Synthetic clipboard denial');qa.clipboardWrites.push(text);}}});`);
    await click('[data-act="select"][data-id="pitch-team"]');
    const pitch = '[data-act="copy-chicagoshots-pitch"]';
    const sportsPitch = pitch + '[data-id="pitch-team"]';
    const generalPitch = pitch + '[data-id="pitch-company"]';
    await until(`document.querySelector(${JSON.stringify(sportsPitch)})`);
    check(await evaluate(`document.querySelector(${JSON.stringify(sportsPitch)})?.textContent==='Copy pitch draft'&&!document.querySelector('[data-act="propose"]')`),
      'ChicagoShots Sports leads offer the pitch draft instead of the unrelated software proposal.');
    const originalTeam = structuredClone(doc(key).tenants.get(historyTenant).find(contact => contact.id === 'pitch-team'));
    await click(sportsPitch);
    await until('qa.clipboardWrites.length===1', 'ChicagoShots sports pitch was not copied.');
    const sports = await evaluate('qa.clipboardWrites[0]');
    assert.match(sports,/ChicagoShots/u);
    assert.match(sports,/https:\/\/chicagoshots\.com\/sports\//u);
    assert.match(sports,/Here are examples of ChicagoShots sports media work/u);
    assert.match(sports,/What does your program need from an outside media partner/u);
    assert.doesNotMatch(sports,/We cover games|short recaps|vertical clips|recruiting reels|we provide photography/u);
    assert.match(sports,/Synthetic Sports League/u);
    assert.doesNotMatch(sports,/PRIVATE|Lead capture|PhantomForce|\$[0-9]|@example\.test/u);
    check(await evaluate('qa.store.state.proposals.length===0&&qa.activityWrites.length===0&&qa.store.state.leads.find(row=>row.id==="pitch-team").status==="new"')&&
      callsFor(key).every(call=>call.method==='GET')&&
      JSON.stringify(doc(key).tenants.get(historyTenant).find(contact=>contact.id==='pitch-team'))===JSON.stringify(originalTeam),
      'Copying the sports draft preserves the lead stage and private notes, with zero saved prospects, proposals, or outreach actions changed.');
    await click('[data-act="select"][data-id="pitch-company"]');
    await until(`document.querySelector(${JSON.stringify(generalPitch)})`);
    await click(generalPitch);
    await until('qa.clipboardWrites.length===2', 'ChicagoShots general pitch was not copied.');
    const general = await evaluate('qa.clipboardWrites[1]');
    assert.match(general,/ChicagoShots/u);
    assert.match(general,/https:\/\/chicagoshots\.com\/portfolio\//u);
    assert.match(general,/Here are examples of ChicagoShots work/u);
    assert.match(general,/What are you looking for from a media partner/u);
    assert.doesNotMatch(general,/We cover games|short recaps|vertical clips|recruiting reels|we provide photography/u);
    assert.match(general,/Alex/u);
    assert.doesNotMatch(general,/PRIVATE|PhantomForce|\$[0-9]|@example\.test/u);
    check(await evaluate('qa.store.state.leads.find(row=>row.id==="pitch-company").status==="follow-up"')&&
      callsFor(key).every(call=>call.method==='GET'), 'Copying a general pitch preserves Follow-up and writes nothing.');
    await capture('chicagoshots-pitch-'+width);
    if (width === 390) {
      await evaluate('qa.rejectClipboard=true');
      await click(generalPitch);
      await until(`document.querySelector(${JSON.stringify(generalPitch)})?.textContent==='Could not copy'`);
      check(await evaluate('qa.clipboardWrites.length===2')&&callsFor(key).every(call=>call.method==='GET'),
        'A rejected clipboard write reports failure and does not update CRM.');
      await until(`document.querySelector(${JSON.stringify(generalPitch)})?.textContent==='Copy pitch draft'`,
        'Repeated clipboard actions must restore the original button label.');
    }
    await evaluate(`qa.capturedPitch=document.querySelector(${JSON.stringify(pitch)});qa.switch('org');qa.capturedPitch.click();`);
    check(await evaluate('qa.clipboardWrites.length===2'), 'A stale action from ChicagoShots cannot copy a pitch after switching organizations.');
  }
  const legacyProposal = 'other-business-proposal';
  await visit(390, legacyProposal);
  await click('[data-relationship-tab="leads"]');
  await click('[data-act="select"][data-id="follow-1"]');
  check(await evaluate('!!document.querySelector("[data-act=propose]")&&!document.querySelector("[data-act=copy-chicagoshots-pitch]")'),
    'Another organization keeps its existing proposal workflow.');

  for (const kind of ['org', 'session']) {
    const key = 'held-scope-' + kind; await visit(390, key); const before = await saved(), activities = await evaluate('qa.activityWrites.length'); doc(key).next = { hold: true }; await click('[data-act="done-followup"][data-id="follow-1"]'); await held(key);
    await evaluate(`qa.pendingSignal=qa.signals.filter(row=>row.url.includes('/crm/contacts/')).at(-1).signal;qa.switch(${JSON.stringify(kind)})`); await until(kind === 'org' ? 'document.querySelector("[data-crm-account]")?.dataset.crmAccount==="synthetic-org-B"&&qa.store.state.leads.some(row=>row.id==="other-1")' : 'document.querySelector("[data-crm-account]")&&qa.identity.sessionId==="synthetic-crm-session-B"', 'Changed scope did not render.');
    for (const finish of doc(key).held.splice(0)) finish(); await pause(70);
    check(await evaluate('qa.pendingSignal.aborted') && await evaluate('qa.activityWrites.length') === activities, kind + ' switch aborts the actual held PATCH and drops late activity.');
    const remaining = await saved(); check(!remaining || JSON.stringify(remaining) === JSON.stringify(before), kind + ' switch cannot apply the old contact ACK to local memory.');
    check(patches(key).length === 1 && patches(key)[0].tenant === orgA, kind + ' switch dispatches no mutation in the replacement scope.');
    if (kind === 'org') check(await evaluate('!document.querySelector("#mount").textContent.includes("Saved follow-up person")&&document.querySelector("#mount").textContent.includes("Different organization person")'), 'Changed organization shows no old contact content.');
  }
  const foreign = 'foreign-lead'; await visit(390, foreign); await evaluate('qa.foreignControl=document.querySelector("[data-act=done-followup][data-id=follow-1]");qa.store.state.leads.find(row=>row.id==="follow-1").ws="synthetic-org-B";qa.foreignControl.click()'); await pause(50);
  check(patches(foreign).length === 0 && await evaluate('qa.activityWrites.length===0'), 'A captured control whose contact belongs to another organization cannot PATCH the current organization.');

  const uncertain = 'uncertain-create'; await visit(390, uncertain); await click('[data-crm-add]'); await change('[data-crm-contact-form] [name="name"]', 'Uncertain synthetic new contact', 'input'); await change('[data-crm-contact-form] [name="email"]', 'uncertain@example.test', 'input');
  doc(uncertain).next = { hold: true, status: 503, commitOnFailure: true }; await evaluate('qa.oldCreateForm=document.querySelector("[data-crm-contact-form]");qa.oldCreateForm.requestSubmit()'); await held(uncertain);
  check(await evaluate('!qa.store.state.leads.some(row=>row.name==="Uncertain synthetic new contact")&&qa.activityWrites.length===0'), 'A pending new contact is not inserted or announced before an acknowledged create.');
  await release(uncertain); await until('document.querySelector("[data-crm-contact-form] [type=submit]")?.disabled&&document.querySelector("[data-crm-reload]")', 'Uncertain create did not block duplicate submission.');
  check(doc(uncertain).tenants.get(orgA).filter(row => row.name === 'Uncertain synthetic new contact').length === 1 && await evaluate('!qa.store.state.leads.some(row=>row.name==="Uncertain synthetic new contact")&&!document.querySelector("[data-crm-retry]")&&document.querySelector("[data-crm-contact-form] [name=name]").value==="Uncertain synthetic new contact"'), 'An unconfirmed create keeps the typed form, avoids a false local ACK, and offers reload rather than an unsafe create retry.');
  await evaluate('qa.oldCreateForm.dispatchEvent(new SubmitEvent("submit",{bubbles:true,cancelable:true}));document.querySelector("[data-crm-contact-form]").dispatchEvent(new SubmitEvent("submit",{bubbles:true,cancelable:true}))'); await pause(30);
  check(callsFor(uncertain).filter(row => row.method === 'POST').length === 1, 'Captured and current form submissions cannot duplicate an uncertain new contact.');
  doc(uncertain).holdRead = true; await click('[data-crm-reload]'); await held(uncertain);
  check(await evaluate('document.querySelector("[data-crm-contact-form] [type=submit]").disabled'), 'A requested reload leaves creation blocked until its fresh native response arrives.');
  await release(uncertain); await until('qa.store.state.leads.some(row=>row.name==="Uncertain synthetic new contact")&&!document.querySelector("[data-crm-contact-form] [type=submit]").disabled', 'Successful explicit reload did not resolve uncertain creation.');
  check(await evaluate('qa.store.state.leads.filter(row=>row.name==="Uncertain synthetic new contact").length===1&&qa.activityWrites.length===0') && callsFor(uncertain).filter(row => row.method === 'POST').length === 1, 'Explicit reload finds the one saved contact without inventing a receipt, activity, or second POST.');

  const historyKey = mobileHistoryCase;
  const financeSelector = '[data-client-history-finances]';
  const financeMetrics = () => evaluate(`Object.fromEntries(
    [...document.querySelectorAll('[data-client-history-finance-currency]')].map(card => [
      card.dataset.clientHistoryFinanceCurrency, Object.fromEntries(
        [...card.querySelectorAll('[data-client-history-finance-metric]')]
          .map(metric => [metric.dataset.clientHistoryFinanceMetric, metric.textContent.trim()])
      )
    ])
  )`);
  const includesMoney = (display, amount) => typeof display === 'string' && display.includes(amount);
  doc(historyKey).historyHold = historyFirst;
  await visit(390, historyKey);
  await held(historyKey);
  await until('!!document.querySelector("[data-client-directory-search]")&&!!document.querySelector("[data-client-business-history]")');
  await change('[data-client-directory-search]', 'Briar Sports', 'input');
  check(await evaluate("[...document.querySelectorAll('[data-act=select-client]')].filter(row=>!row.hidden).length===1"), 'Clients finds the exact company and hides unrelated rows');
  await click('[data-act=select-client][data-id="' + historySecond + '"]');
  await until('document.querySelector("[data-client-business-history]")?.textContent.includes("Briar completed shoot")');
  for (const finish of doc(historyKey).held.splice(0)) finish();
  check(await evaluate("qa.signals.filter(row=>row.url.includes('business-history'))[0].signal.aborted && !document.querySelector('[data-client-business-history]').textContent.includes('Aurora private shoot')"), 'Selecting another client aborts the prior history fetch and keeps its evidence out');
  const briarFinances = await financeMetrics();
  check(Object.keys(briarFinances).sort().join(',') === 'EUR,USD' &&
    includesMoney(briarFinances.USD.billedMinor, '200.00') &&
    includesMoney(briarFinances.USD.collectedMinor, '50.00') &&
    includesMoney(briarFinances.USD.outstandingMinor, '150.00') &&
    includesMoney(briarFinances.USD.costMinor, '110.00') &&
    includesMoney(briarFinances.USD.netCashMinor, '60.00') && /[-−]/u.test(briarFinances.USD.netCashMinor) &&
    includesMoney(briarFinances.EUR.billedMinor, '120.99') &&
    includesMoney(briarFinances.EUR.collectedMinor, '0.00') &&
    includesMoney(briarFinances.EUR.outstandingMinor, '120.99'),
    'Client finances show the verified billed, collected, outstanding, costs and signed cash amounts by currency, without stale finance from another contact.');
  check(await evaluate(`document.querySelector('[data-client-history-invoice="invoice-briar-legacy"]')?.textContent.includes('Via linked project')`),
    'Client history identifies legacy invoice evidence from the exact linked project.');
  check(await evaluate("document.querySelector('[data-client-history-balance]')?.textContent.includes('150.00')&&document.querySelector('[data-client-history-receipt]')?.href==='https://example.test/briar-proof'"), 'Client history shows persisted payment evidence and a same-currency remaining balance');
  await evaluate("window.addEventListener('pf:open-client-history-record', event=>qa.routes.push(event.detail))");
  await click('[data-client-history-open-invoice="invoice-briar"]');
  const route = await evaluate('qa.routes.at(-1)');
  check(route?.kind === 'invoice' && route.contactId === historySecond && route.tenantId === historyTenant && route.recordId === 'invoice-briar', 'Invoice navigation carries only the verified selected record context');
  const briarHistoryPath = `/orgs/${historyTenant}/crm/contacts/${historySecond}/business-history`;
  const briarHistoryReads = () => callsFor(historyKey).filter(row => row.method === 'GET' && row.path === briarHistoryPath).length;
  const readsBeforeLegacyOpen = briarHistoryReads();
  await click('[data-client-history-open-invoice="invoice-briar-legacy"]');
  await until('qa.routes.at(-1)?.recordId === "invoice-briar-legacy"', 'The confirmed legacy link did not open.');
  const legacyRoute = await evaluate('qa.routes.at(-1)');
  check(legacyRoute?.kind === 'invoice' && legacyRoute.contactId === historySecond && legacyRoute.tenantId === historyTenant &&
    legacyRoute.recordId === 'invoice-briar-legacy' && legacyRoute.linkedProjectId === 'project-briar' &&
    briarHistoryReads() === readsBeforeLegacyOpen + 1, 'A via-project invoice opens the exact legacy invoice after a fresh read for the selected client.');
  await capture('client-history-390');

  const routesBeforeStaleLink = await evaluate('qa.routes.length');
  doc(historyKey).historyHideLegacyInvoice = true;
  await click('[data-client-history-open-invoice="invoice-briar-legacy"]');
  await until('document.querySelector("[data-client-history-invoice-open-status]")?.textContent.includes("Refresh history")',
    'A changed legacy link did not require a client-history refresh.');
  check(await evaluate('qa.routes.length') === routesBeforeStaleLink && briarHistoryReads() === readsBeforeLegacyOpen + 2,
    'A legacy invoice absent on the fresh scoped read cannot open from stale client history.');
  doc(historyKey).historyHideLegacyInvoice = false;

  const receiptDownload = '[data-client-history-receipt-download="payment-briar"]';
  await click('[data-client-history-invoice="invoice-briar"] details summary');
  await evaluate(`(() => { const create = URL.createObjectURL.bind(URL), click = HTMLAnchorElement.prototype.click, blobs = new Map();
    qa.downloads = []; qa.receiptBlobs = blobs;
    URL.createObjectURL = blob => { const url = create(blob); blobs.set(url, blob); return url; };
    HTMLAnchorElement.prototype.click = function() {
      const blob = blobs.get(this.href); if (!blob) return click.call(this);
      const name = this.download;
      void blob.arrayBuffer().then(bytes => qa.downloads.push({ name, mediaType: blob.type,
        content: btoa(String.fromCharCode(...new Uint8Array(bytes))) }));
    };
  })()`);
  await click(receiptDownload);
  await until('qa.downloads.length===1', 'The authenticated file was not downloaded from Client History.');
  const expectedDownload = { name: historyReceiptAttachment.fileName, mediaType: historyReceiptAttachment.mediaType, content: historyReceiptContent };
  check(JSON.stringify(await evaluate('qa.downloads[0]')) === JSON.stringify(expectedDownload) &&
    callsFor(historyKey).filter(row => row.path === historyReceiptPath).length === 1,
    'Client History downloads the exact persisted binary through the authorized receipt route');
  doc(historyKey).holdReceiptFile = true;
  await click(receiptDownload); await held(historyKey);
  doc(historyKey).historyPartial = true;
  await change('[data-client-directory-search]', '', 'input');
  await click('[data-act=select-client][data-id="' + historyFirst + '"]');
  await until('document.querySelector("[data-client-business-history]")?.textContent.includes("Aurora private shoot")');
  await release(historyKey); await pause(100);
  check(Object.keys(await financeMetrics()).join(',') === 'CAD', 'Changing clients replaces the previous contact’s verified currency cards.');
  check(await evaluate('qa.downloads.length===1&&qa.receiptBlobs.size===1&&!document.querySelector("[data-client-history-receipt-download]")'),
    'Changing clients before the receipt response arrives discards the old download');
  await click('[data-act=select-client][data-id="' + historySecond + '"]');
  await until('document.querySelector("[data-client-business-history]")?.textContent.includes("Matched payments are unavailable.")');
  check(await evaluate("document.querySelector('[data-client-history-invoice]').textContent.includes('200.00')&&!document.querySelector('[data-client-history-balance]')"), 'Ledger outage leaves the saved invoice amount visible without inventing a balance');
  const partialFinances = await financeMetrics();
  check(includesMoney(partialFinances.USD?.billedMinor, '200.00') &&
    includesMoney(partialFinances.EUR?.billedMinor, '120.99') &&
    Object.values(partialFinances).every(row => ['collectedMinor', 'outstandingMinor', 'costMinor', 'netCashMinor']
      .every(key => row[key] === 'Unavailable')),
    'Unavailable saved payment and cost evidence leaves each verified billed amount visible without stale values or fake zeros.');
  doc(historyKey).historyForeign = true;
  await click('[data-client-history-retry]');
  await until('!!document.querySelector("[data-client-business-history] [role=alert]")');
  check(await evaluate(`!document.querySelector('[data-client-history-project], [data-client-history-invoice], ${financeSelector}')`),
    'A wrong-organization envelope clears client projects, invoices and finances.');
  await evaluate("qa.switch('org')");
  await until("!document.querySelector('[data-client-business-history]')");
  check(callsFor(historyKey).filter(row=>row.path.endsWith('/business-history')).every(row=>row.method==='GET'&&row.tenant===historyTenant), 'The history view performs only same-workspace reads');

  await visit(1440, desktopHistoryCase);
  await click('[data-act=select-client][data-id="' + historySecond + '"]');
  await until(`!!document.querySelector('${financeSelector} [data-client-history-finance-currency="EUR"]')`,
    'Client finances did not appear on desktop.');
  await capture('client-finances-1440');
  doc(desktopHistoryCase).historyCostsUnavailable = true;
  await click('[data-client-history-retry]');
  await until('document.querySelector(\'[data-client-history-finance-currency="USD"] [data-client-history-finance-metric="costMinor"]\')?.textContent.trim() === "Unavailable"');
  const availablePayments = await financeMetrics();
  check(includesMoney(availablePayments.USD?.collectedMinor, '50.00') && includesMoney(availablePayments.USD?.outstandingMinor, '150.00') &&
    Object.values(availablePayments).every(row => row.costMinor === 'Unavailable' && row.netCashMinor === 'Unavailable'),
    'An isolated cost outage preserves matched payments and open balances while cash after costs stays unavailable.');
  doc(desktopHistoryCase).historyHold = historyFirst;
  await click('[data-act=select-client][data-id="' + historyFirst + '"]');
  await held(desktopHistoryCase);
  await evaluate("qa.pendingHistory = qa.signals.filter(row => row.url.includes('/business-history')).at(-1).signal; qa.switch('org')");
  await until(`!document.querySelector('[data-client-business-history]') && qa.tenant === ${JSON.stringify(orgB)}`);
  await release(desktopHistoryCase);
  check(await evaluate(`qa.pendingHistory.aborted && !document.querySelector('${financeSelector}')`),
    'Changing workspaces aborts pending client finances and removes the pane before stale evidence can display.');

  const completionKey='client-history-completed-390',completionData=doc(completionKey);
  const completeAction='[data-client-history-log-work]',completeForm='[data-client-completed-work-form]';
  const completeSubmit='[data-client-completed-work-submit]',completeDate=`${completeForm} [name="completedOn"]`;
  const completedWrites=()=>callsFor(completionKey).filter(row=>row.path===completionPath);
  const completedTitle='Backdated Briar interview edit',completedDate='2026-11-14',completedNotes='Approved final cut delivered earlier.';
  const selectHistoryClient=id=>click('[data-act=select-client][data-id="'+id+'"]');
  const fillCompleted=async (title,date,notes)=>{
    await change(`${completeForm} [name="title"]`,title,'input');
    await change(completeDate,date,'input');
    await change(`${completeForm} [name="notes"]`,notes,'input');
  };
  await visit(390,completionKey);
  await selectHistoryClient(historySecond);
  await until('document.querySelector("[data-client-business-history]")?.textContent.includes("Briar completed shoot")');
  await click(completeAction);
  const completedFields=await evaluate(`(() => {const form=document.querySelector(${JSON.stringify(completeForm)});
    return {names:[...new FormData(form).keys()].sort(),date:form.elements.completedOn.value,max:form.elements.completedOn.max,
      client:document.querySelector('[data-act=select-client][aria-pressed=true]')?.dataset.id};})()`);
  check(JSON.stringify(completedFields.names)===JSON.stringify(['completedOn','notes','title'])&&
    completedFields.date===completedFields.max&&completedFields.client===historySecond,
    'Log completed work fixes the selected client, with an editable title, Chicago completion date and notes');
  await fillCompleted(completedTitle,'9999-12-31',completedNotes);
  await evaluate(`document.querySelector(${JSON.stringify(completeForm)}).requestSubmit()`);
  check(completedWrites().length===0&&await evaluate(`!document.querySelector(${JSON.stringify(completeDate)}).validity.valid`),
    'A future completion date cannot send a project write');
  await change(completeDate,completedDate,'input');
  await capture('log-completed-work-390');
  completionData.loseCompletionResponse=true;
  const readCount=callsFor(completionKey).filter(row=>row.path.endsWith('/business-history')).length;
  await click(completeSubmit);
  await until('Boolean(document.querySelector("[data-client-completed-work-error]")?.textContent.trim())');
  const originalCompletion=completedWrites()[0]?.body;
  check(completionData.completedWork.size===1&&originalCompletion.tenant_id===historyTenant&&
    originalCompletion.client_contact_id===historySecond&&originalCompletion.completed_on===completedDate&&
    originalCompletion.title===completedTitle&&originalCompletion.notes===completedNotes&&
    await evaluate(`document.querySelector(${JSON.stringify(completeDate)}).value==='${completedDate}'&&
      document.querySelector(${JSON.stringify(completeDate)}).matches(':disabled')`),
    'A committed 503 keeps the exact backdated client work locked for retry');
  const completedRecord=completionData.completedWork.get(originalCompletion.request_id).record;
  const savedProjectLink=`.client-history-actions [data-client-history-open-project="${completedRecord.id}"]`;
  const savedProjectRow=`[data-client-history-project="${completedRecord.id}"]`;
  await click(completeSubmit);
  await until(`!document.querySelector(${JSON.stringify(completeForm)})&&!!document.querySelector(${JSON.stringify(savedProjectLink)})`,
    'Verified save did not reload the native client history.');
  check(completedWrites().length===2&&JSON.stringify(completedWrites()[1].body)===JSON.stringify(originalCompletion)&&
    completionData.completedWork.size===1&&completedRecord.status==='complete'&&
    callsFor(completionKey).filter(row=>row.path.endsWith('/business-history')).length>readCount&&
    await evaluate(`document.querySelectorAll(${JSON.stringify(savedProjectRow)}).length===1&&
      document.querySelector(${JSON.stringify(savedProjectLink)}).getAttribute('href')==='#page/business-projects'&&
      document.activeElement.matches('[data-client-completed-work-notice]')`),
    'The same request confirms one completed project, and native history reload provides its Projects link');
  await evaluate("window.addEventListener('pf:open-client-history-record', event=>qa.routes.push(event.detail))");
  await click(savedProjectLink);
  const completedRoute=await evaluate('qa.routes.at(-1)');
  check(completedRoute?.recordId===completedRecord.id&&completedRoute.contactId===historySecond&&
    completedRoute.tenantId===historyTenant&&completedRoute.kind==='project',
    'The completed-project link emits only the verified client and record context');

  await click(completeAction);
  await change(`${completeForm} [name="title"]`,'Gridiron Queens 10U media gig','input');
  await change(`${completeForm} [name="notes"]`,'Two selected portfolio photos. Exact work completion date not confirmed.','input');
  await evaluate(`(()=>{const input=document.querySelector(${JSON.stringify(`${completeForm} [name="completionDateUnknown"]`)});input.checked=true;input.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  check(await evaluate(`(()=>{const date=document.querySelector(${JSON.stringify(completeDate)});return date.disabled&&!date.required&&document.querySelector(${JSON.stringify(`${completeForm} [name="completionDateUnknown"]`)}).checked})()`),
    'Marking the completion date unknown disables the date without changing a guessed date');
  await click(completeSubmit);
  await until(`!document.querySelector(${JSON.stringify(completeForm)})&&document.querySelector('[data-client-business-history]')?.textContent.includes('Gridiron Queens 10U media gig')`);
  const undatedWrite=completedWrites()[2]?.body;
  check(completedWrites().length===3&&undatedWrite.completed_on===null&&undatedWrite.title==='Gridiron Queens 10U media gig'&&
    [...completionData.completedWork.values()].some(row=>row.record.title===undatedWrite.title&&row.record.completedOn===null),
    'The client work record saves with a truthful unknown completion date and displays the saved history');

  const delayedTitle='Delayed Briar delivery';
  await click(completeAction);
  await fillCompleted(delayedTitle,completedDate,'Private next saved project.');
  await evaluate(`qa.oldCompletionForm=document.querySelector(${JSON.stringify(completeForm)})`);
  completionData.holdCompletion=true;
  await click(completeSubmit); await held(completionKey);
  await selectHistoryClient(historyFirst);
  await until('document.querySelector("[data-client-business-history]")?.textContent.includes("Aurora private shoot")');
  await release(completionKey);
  await evaluate('qa.oldCompletionForm.dispatchEvent(new SubmitEvent("submit",{bubbles:true,cancelable:true}))');
  await pause(75);
  check(completedWrites().length===4&&completedWrites()[3].body.client_contact_id===historySecond&&
    await evaluate(`!document.querySelector(${JSON.stringify(completeForm)})&&
      !document.querySelector('[data-client-business-history]').textContent.includes(${JSON.stringify(delayedTitle)})`),
    'The late save and stale form cannot display or write Briar work after selecting Aurora');
  await selectHistoryClient(historySecond);
  await until(`document.querySelector('[data-client-business-history]')?.textContent.includes(${JSON.stringify(delayedTitle)})`);
  check(completionData.completedWork.size===3,'Reopening Briar finds all three saved work records without another create');
  await evaluate("qa.identity={...qa.identity,orgRole:'member',role:'client'};qa.switch('session')");
  await until('document.querySelector("[data-client-directory-search]")');
  check(await evaluate(`!document.querySelector(${JSON.stringify(completeAction)})&&!document.querySelector(${JSON.stringify(completeForm)})`)&&
    completedWrites().length===4,'Read-only client view exposes no completed-work creation control');

  const startKey = 'client-history-start-390';
  const startDesktopKey = 'client-history-start-1440';
  const startData = doc(startKey);
  const startDesktopData = doc(startDesktopKey);
  const startAction = '[data-client-history-start-project]';
  const startForm = '[data-client-start-project-form]';
  const startSubmit = '[data-client-start-project-submit]';
  const startDate = startForm + ' [name="dueOn"]';
  const startTitle = 'Briar tournament production brief';
  const startDue = '2030-04-09';
  const startNotes = 'Confirm two cameras and send the internal shoot brief.';
  const startWrites = key => callsFor(key).filter(row => row.path === startProjectPath);
  const fillStartedProject = async (title, date, notes) => {
    await change(startForm + ' [name="title"]', title, 'input');
    await change(startDate, date, 'input');
    await change(startForm + ' [name="notes"]', notes, 'input');
  };
  await visit(390, startKey);
  await selectHistoryClient(historySecond);
  await until('document.querySelector("[data-client-business-history]")?.textContent.includes("Briar completed shoot")');
  check(await evaluate('!!document.querySelector("[data-client-history-start-project]")&&!!document.querySelector("[data-client-history-log-work]")') &&
    startWrites(startKey).length === 0,
    'A saved active client offers Start project and Log completed work without creating either automatically');
  await click(startAction);
  const startFields = await evaluate('(() => {const form=document.querySelector(' + JSON.stringify(startForm) + ');return {'
    + 'names:[...new FormData(form).keys()].sort(),due:form.elements.dueOn.value,required:form.elements.dueOn.required,'
    + 'max:form.elements.dueOn.max,client:document.querySelector("[data-act=select-client][aria-pressed=true]")?.dataset.id,'
    + 'focus:document.activeElement===form.elements.title,completedForm:!!document.querySelector("[data-client-completed-work-form]")};})()');
  check(JSON.stringify(startFields.names) === JSON.stringify(['dueOn', 'notes', 'title']) &&
    startFields.due === '' && !startFields.required && startFields.max === '' && startFields.client === historySecond &&
    startFields.focus && !startFields.completedForm && startWrites(startKey).length === 0,
    'Start project fixes the selected client, focuses the title, and leaves its target date and notes optional');
  await fillStartedProject(startTitle, startDue, startNotes);
  await capture('start-client-project-390');
  startData.loseStartResponse = 429;
  const startReadCount = callsFor(startKey).filter(row => row.path.endsWith('/business-history')).length;
  await click(startSubmit);
  await until('Boolean(document.querySelector("[data-client-start-project-error]")?.textContent.trim())',
    'An unconfirmed start did not expose its retry.');
  const originalStart = startWrites(startKey)[0]?.body;
  check(startWrites(startKey).length === 1 && startData.startedProjects.size === 1 &&
    originalStart.tenant_id === historyTenant && originalStart.client_contact_id === historySecond &&
    originalStart.title === startTitle && originalStart.due_on === startDue && originalStart.notes === startNotes &&
    await evaluate('(()=>{const form=document.querySelector(' + JSON.stringify(startForm) + ');return form?.elements.title.value==='
      + JSON.stringify(startTitle) + '&&form.elements.title.disabled&&form.elements.dueOn.value===' + JSON.stringify(startDue)
      + '&&form.elements.notes.value===' + JSON.stringify(startNotes) + '&&!document.querySelector("[data-client-start-project-notice]")})()'),
    'An unconfirmed reply keeps the original title, due date, notes and client locked for exact retry');
  const started = startData.startedProjects.get(originalStart.request_id).record;
  const startLink = '.client-history-actions [data-client-history-open-project="' + started.id + '"]';
  const startRow = '[data-client-history-project="' + started.id + '"]';
  startData.wrongStartAcknowledgment = true;
  await click(startSubmit);
  await until('Boolean(document.querySelector("[data-client-start-project-error]")?.textContent.trim())');
  check(startWrites(startKey).length === 2 &&
    await evaluate('document.querySelector(' + JSON.stringify(startForm) + ')?.elements.title.disabled&&!document.querySelector('
      + JSON.stringify(startLink) + ')'), 'A confirmation naming a different client cannot expose a project link or unlock the exact retry');
  await click(startSubmit);
  await until('!document.querySelector(' + JSON.stringify(startForm) + ')&&!!document.querySelector(' + JSON.stringify(startLink) + ')',
    'Starting the project did not refresh saved history and expose the exact project link.');
  const retriedStarts = startWrites(startKey);
  check(retriedStarts.length === 3 && retriedStarts.every(write => JSON.stringify(write.body) === JSON.stringify(originalStart)) &&
    startData.startedProjects.size === 1 && started.status === 'briefing' && started.customer === 'Briar Sports' &&
    !Object.hasOwn(started, 'completedOn') && callsFor(startKey).filter(row => row.path.endsWith('/business-history')).length > startReadCount &&
    await evaluate('(()=>{const row=document.querySelector(' + JSON.stringify(startRow) + ');return document.querySelectorAll('
      + JSON.stringify(startRow) + ').length===1&&row.textContent.includes("Briefing")&&row.querySelector("time")?.dateTime==='
      + JSON.stringify(startDue) + '&&document.querySelector(' + JSON.stringify(startLink)
      + ').getAttribute("href")==="#page/business-projects"&&document.activeElement.matches("[data-client-start-project-notice]")})()'),
    'Exact retry confirms one briefing project and its target date through the freshly loaded native client history');
  await evaluate("window.addEventListener('pf:open-client-history-record', event=>qa.routes.push(event.detail))");
  await click(startLink);
  const startedRoute = await evaluate('qa.routes.at(-1)');
  check(startedRoute?.recordId === started.id && startedRoute.contactId === historySecond &&
    startedRoute.tenantId === historyTenant && startedRoute.kind === 'project',
    'Started-project navigation carries the exact saved project and client to Projects');

  const delayedStartTitle = 'Briar private next shoot brief';
  await click(startAction);
  await fillStartedProject(delayedStartTitle, startDue, 'A separate private briefing.');
  await evaluate('qa.oldStartForm=document.querySelector(' + JSON.stringify(startForm) + ')');
  startData.holdStart = true;
  await click(startSubmit); await held(startKey);
  await selectHistoryClient(historyFirst);
  await until('document.querySelector("[data-client-business-history]")?.textContent.includes("Aurora private shoot")');
  await release(startKey);
  await evaluate('qa.oldStartForm.dispatchEvent(new SubmitEvent("submit",{bubbles:true,cancelable:true}))');
  await pause(75);
  check(startWrites(startKey).length === 4 && startWrites(startKey)[3].body.client_contact_id === historySecond &&
    await evaluate('!document.querySelector(' + JSON.stringify(startForm) + ')&&!document.querySelector("[data-client-business-history]").textContent.includes('
      + JSON.stringify(delayedStartTitle) + ')'),
    'A late Start project reply and stale form cannot write or display another client’s project');
  await selectHistoryClient(historySecond);
  await until('document.querySelector("[data-client-business-history]")?.textContent.includes(' + JSON.stringify(delayedStartTitle) + ')');
  check(startData.startedProjects.size === 2 && startWrites(startKey).length === 4,
    'Returning to the original client reads the already saved project without another write');
  await evaluate("qa.identity={...qa.identity,orgRole:'member',role:'client'};qa.switch('session')");
  await until('!!document.querySelector("[data-client-directory-search]")');
  check(await evaluate('!document.querySelector(' + JSON.stringify(startAction) + ')&&!document.querySelector('
    + JSON.stringify(startForm) + ')') && startWrites(startKey).length === 4,
    'Read-only access exposes no project start action or write');

  await visit(1440, startDesktopKey);
  await selectHistoryClient(historySecond);
  await until('document.querySelector("[data-client-business-history]")?.textContent.includes("Briar completed shoot")');
  await click(startAction);
  await click('[data-client-start-project-cancel]');
  check(startWrites(startDesktopKey).length === 0 &&
    await evaluate('!document.querySelector(' + JSON.stringify(startForm) + ')'),
    'Canceling the Start project editor sends no request');
  await click(startAction);
  await change(startForm + ' [name="title"]', 'Briar optional details briefing', 'input');
  await capture('start-client-project-1440');
  await click(startSubmit);
  await until('document.querySelector("[data-client-business-history]")?.textContent.includes("Briar optional details briefing")');
  const optionalWrite = startWrites(startDesktopKey)[0]?.body;
  const optionalProject = startDesktopData.startedProjects.get(optionalWrite.request_id).record;
  check(optionalWrite.due_on == null && optionalProject.due === '' && optionalProject.notes === '' &&
    optionalProject.status === 'briefing' && !Object.hasOwn(optionalProject, 'completedOn') &&
    await evaluate('(()=>{const row=document.querySelector(\'[data-client-history-project="' + optionalProject.id
      + '"]\');return row?.textContent.includes("Briefing")&&!row.querySelector("time")})()'),
    'A title alone starts an active briefing without inventing a target or completion date');

  await click(startAction);
  await change(startForm + ' [name="title"]', 'Private project before business change', 'input');
  await evaluate('qa.oldStartForm=document.querySelector(' + JSON.stringify(startForm) + ')');
  startDesktopData.holdStart = true;
  await click(startSubmit); await held(startDesktopKey);
  await evaluate("qa.switch('org')");
  await until('qa.tenant===' + JSON.stringify(orgB) + '&&!document.querySelector("[data-client-business-history]")');
  await release(startDesktopKey);
  await evaluate('qa.oldStartForm.dispatchEvent(new SubmitEvent("submit",{bubbles:true,cancelable:true}))');
  await pause(75);
  check(startWrites(startDesktopKey).length === 2 && startWrites(startDesktopKey).every(row => row.tenant === historyTenant) &&
    await evaluate('!document.querySelector(' + JSON.stringify(startForm) + ')&&!document.body.textContent.includes("Private project before business change")'),
    'The pending project reply and detached form cannot expose or create a project in the next business');

  const importKey = 'client-import-390', importDesktopKey = 'client-import-1440';
  const importReview = '[data-crm-import-review]', importApply = '[data-crm-import-apply]';
  const importRefresh = '[data-crm-import-refresh]', importCancel = '[data-crm-import-cancel]';
  const importCalls = (key, route) => callsFor(key).filter(row => row.path === route);
  const importCsv = [
    '"name","company","email","status","tags","notes"',
    '"Aster Saturdays","Aster Club","","new","lane:sports-fitness","Unconfirmed coverage interest"',
    '"Saved follow-up person","Synthetic company","follow-1@example.test","new","",""',
    '"Aster Saturdays","Aster Club","","new","lane:sports-fitness","A repeated row"',
    '"Cedar Tournaments","Cedar League","","new","lane:sports-fitness","Unsent offer"',
  ].join('\r\n');
  const selectImportFile = () => evaluate(`(() => {
    const input = document.querySelector('[data-crm-import]');
    if (!input || input.disabled) throw Error('CRM CSV file input is unavailable.');
    const transfer = new DataTransfer();
    transfer.items.add(new File([${JSON.stringify(importCsv)}], 'scoped-prospects.csv', { type: 'text/csv' }));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const reviewText = () => evaluate(`document.querySelector(${JSON.stringify(importReview)})?.innerText`);
  const reviewHasCounts = (fresh, skipped) => {
    const expected = JSON.stringify(fresh + ' new · ' + skipped + ' skipped');
    return `document.querySelector(${JSON.stringify(importReview)})?.textContent.includes(${expected})`;
  };
  await visit(390, importKey);
  const importData = doc(importKey);
  const originalContacts = clone(importData.tenants.get(historyTenant));
  await selectImportFile();
  await until(reviewHasCounts(2, 2), 'The selected file did not display a mixed CRM preview.');
  const originalPreview = await reviewText();
  check(!importCalls(importKey, importApplyPath).length &&
    JSON.stringify(importData.tenants.get(historyTenant)) === JSON.stringify(originalContacts) &&
    ['Aster Saturdays', 'Aster Club', 'Saved follow-up person', 'Existing', 'Duplicate', 'Cedar Tournaments', 'Cedar League']
      .every(label => originalPreview.includes(label)),
    'Selecting a CSV previews the scoped names, organizations and classifications without an import.');
  await capture('crm-import-review-390');

  importData.addContactBeforeImport = true;
  await click(importApply);
  await until(`document.querySelector(${JSON.stringify(importRefresh)})`, 'A changed CRM did not offer a fresh preview.');
  check(importCalls(importKey, importApplyPath).length === 1 && importCalls(importKey, importPreviewPath).length === 1 &&
    await evaluate(`!document.querySelector(${JSON.stringify(importApply)}) || document.querySelector(${JSON.stringify(importApply)}).disabled`),
    'A conflict invalidates apply and requires an explicit preview refresh.');
  const rejectedApply = importCalls(importKey, importApplyPath)[0].body;
  check(JSON.stringify(rejectedApply.rows) === JSON.stringify(importCalls(importKey, importPreviewPath)[0].body.rows),
    'Apply sends the exact CSV rows originally reviewed.');

  await click(importRefresh);
  await until(reviewHasCounts(1, 3), 'The fresh preview did not reflect the independently saved contact.');
  check(importCalls(importKey, importApplyPath).length === 1 && importCalls(importKey, importPreviewPath).length === 2 &&
    !importData.tenants.get(historyTenant).some(row => row.name === 'Cedar Tournaments'),
    'Refreshing a conflicted preview does not create the remaining approved prospect.');
  importData.holdImportApply = true;
  await click(importApply);
  await held(importKey);
  const acceptedApply = importCalls(importKey, importApplyPath)[1].body;
  check(acceptedApply.planId !== rejectedApply.planId &&
    JSON.stringify(acceptedApply.rows) === JSON.stringify(rejectedApply.rows) &&
    await evaluate('!qa.store.state.leads.some(row=>row.name==="Cedar Tournaments")'),
    'The explicit second apply uses the refreshed plan and waits for a server acknowledgment.');
  await release(importKey);
  await until('qa.store.state.leads.some(row=>row.name==="Cedar Tournaments")',
    'The acknowledged import did not refresh the native ChicagoShots list.');
  check(importCalls(importKey, importApplyPath).length === 2 &&
    importData.tenants.get(historyTenant).filter(row => row.name === 'Cedar Tournaments').length === 1 &&
    importData.tenants.get(historyTenant).filter(row => row.name === 'Aster Saturdays').length === 1 &&
    JSON.stringify(importData.tenants.get(historyTenant).slice(0, originalContacts.length)) === JSON.stringify(originalContacts) &&
    await evaluate(`!document.querySelector(${JSON.stringify(importReview)})`),
    'The acknowledged import creates only the remaining prospect and leaves each preexisting contact intact.');

  await visit(1440, importDesktopKey);
  await selectImportFile();
  await until(reviewHasCounts(2, 2));
  await click(importCancel);
  await until(`!document.querySelector(${JSON.stringify(importReview)})`);
  check(!importCalls(importDesktopKey, importApplyPath).length, 'Canceling a reviewed import sends no apply.');
  await selectImportFile();
  await until(reviewHasCounts(2, 2));
  await evaluate(`qa.oldImportApply=document.querySelector(${JSON.stringify(importApply)})`);
  await evaluate("qa.switch('org')");
  await until(`qa.tenant===${JSON.stringify(orgB)}&&!document.querySelector(${JSON.stringify(importReview)})`);
  await evaluate('qa.oldImportApply.click()');
  await pause(75);
  check(!importCalls(importDesktopKey, importApplyPath).length &&
    await evaluate('!document.body.textContent.includes("Aster Saturdays")'),
    'Switching businesses clears the review and prevents a captured action from applying it.');

  await cdp.settle();
  check(!external.length && !serverErrors.length && !cdp.errors.length,
    'No external request, synthetic server error or uncaught product error occurred. ' +
    JSON.stringify({ external, serverErrors, browserErrors: cdp.errors }));
  check(requests.every(row => row.method === 'GET' || row.method === 'PATCH' && /^\/orgs\/synthetic-org-[AB]\/crm\/contacts\//u.test(row.path) ||
    row.method === 'POST' && (row.path === `/orgs/${orgA}/crm/contacts` ||
      row.path === completionPath && row.key === completionKey && row.tenant === historyTenant ||
      row.path === startProjectPath && [startKey, startDesktopKey].includes(row.key) && row.tenant === historyTenant ||
      [importPreviewPath, importApplyPath].includes(row.path) && [importKey, importDesktopKey].includes(row.key) && row.tenant === historyTenant)),
    'Only native metadata reads, explicit contact changes, scoped project saves and scoped imports were exercised.');
  const result = { ok: true, suite: 'crm-ack-browser', checks, viewports: [320, 390, 1440], actualCrmRender: true, actualOrgClient: true, hiddenOwnedProfile: true, loopbackOnly: true, noProviderCalls: true, layouts, artifacts };
  writeFileSync(path.join(artifacts, 'report.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result));
} catch (error) {
  if (cdp?.errors.length) console.error(cdp.errors);
  throw error;
} finally {
  cdp?.close(); browser?.kill(); for (const data of documents.values()) for (const finish of data.held.splice(0)) finish(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
}
