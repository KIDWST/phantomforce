/* PhantomForce Phantom — workspace surfaces.
   Every widget on the mission grid opens one of these as a focused overlay
   above the dashboard. Registry-driven so the grid can scale to hundreds
   of widgets without changing the shell. */

import {
  store, uid, visible, isAdmin, isOwnerOperator, isLocalDevHost, currentWs, wsName, pushActivity, resolveApproval,
  moneyView, fmtMoney, fmtDate, fmtDateTime, ago, daysUntil, statusLabel,
  PACKAGES, RETAINERS, FINANCE_CATEGORIES, FINANCE_CONNECTORS, MEMORY_CATEGORY_LABELS, MEMORY_RETENTION_DAYS, CHAT_HISTORY_RETENTION_DAYS,
  addMemory, toggleMemoryRemember, forgetMemory, forgetChatHistory, memoryStats, memoryRetention, chatHistoryStats, chatHistoryRetention,
  session, currentTenantId,
  workspaceStorageGetItem, workspaceStorageSetItem,
} from "./store.js?v=phantom-live-20261221-418";
import {
  isDatabaseSession, canManageActiveOrg, fetchServerApprovals, fetchOrgRuns, decideServerRun,
  activeOrgId,
  fetchOrgAuditEvents,
  fetchOrgCrm, fetchClientBusinessHistory, logCompletedClientWork, startClientProject, saveOrgCrmSettings, createOrgCrmContact, pullOrgCrmContacts, updateOrgCrmContact, deleteOrgCrmContact,
  previewChicagoShotsCrmImport, applyChicagoShotsCrmImport,
  captureOrgCrmScope, isOrgCrmScopeCurrent, assertOrgCrmScope,
  proposeWorkGraphAction, fetchWorkGraphActions,
} from "./orgs.js?v=phantom-live-20261221-418";
import {
  proposalServerAvailable, loadProposals, createChicagoShotsQuoteClient,
  createProposal as createServerProposal,
  updateProposal as updateServerProposal,
  deleteProposal as deleteServerProposal,
} from "./proposalpipeline.js?v=phantom-live-20261221-418";
import { mountChicagoShotsQuotes } from "./chicagoshots-quotes.js?v=phantom-live-20261221-418";
import {
  approvalServerAvailable, loadWorkspaceApprovals,
  createWorkspaceApproval as createServerWorkspaceApproval,
  decideWorkspaceApproval as decideServerWorkspaceApproval,
  deleteWorkspaceApproval as deleteServerWorkspaceApproval,
} from "./approvalpipeline.js?v=phantom-live-20261221-418";
import {
  financeServerAvailable, loadFinanceLedger, loadInvoices,
  createFinanceTransaction as createServerFinanceTransaction,
  importFinanceLedger as importServerFinanceLedger,
  reconcileFinanceLedgerTransaction as reconcileServerFinanceTransaction,
  saveFinanceReceiptReference as saveServerFinanceReceipt,
  saveFinanceInvoiceMatch, recordInvoicePaymentOnServer, recordFinanceExpense, saveFinanceExpenseProjectLink, saveInvoiceProjectLink,
  voidFinanceLedgerTransaction as voidServerFinanceTransaction,
  financeReceiptAttachmentView, validateFinanceReceiptFile, encodeFinanceReceiptFile, readFinanceReceiptFile,
  readInvoiceOriginalFile, saveInvoiceOriginalOnServer, importCustomerInvoiceOnServer,
  financeContentKey, financeReceiptLink, createInvoiceOnServer, updateInvoiceDraftOnServer, recordInvoiceIssuedOnServer, voidInvoiceOnServer,
} from "./financeledger.js?v=phantom-live-20261221-418";
import { financeExpenseForm, validateFinanceExpense, expenseProjectChoices, expenseProjectView } from "./finance-expense.js?v=phantom-live-20261221-418";
import {
  canEditExpenseProject, canLinkExpenseProject, canSaveExpenseProjectLink, expenseProjectLinkMarkup, expenseProjectLinkOptions,
  projectLinkRevision,
} from "./finance-expense-link.js?v=phantom-live-20261221-418";
import { planAccountingExport } from "./accounting-export.js?v=phantom-live-20261221-418";
import { openAccountingExportDialog } from "./accounting-export-dialog.js?v=phantom-live-20261221-418";
import { buildStoredZip } from "./zip-store.js?v=phantom-live-20261221-418";
import { openInvoicePrintable } from "./invoices.js?v=phantom-live-20261221-418";
import { mountInvoiceEmailDraft } from "./invoice-email-draft.js?v=phantom-live-20261221-418";
import { canMatchInvoicePayment, invoicePaymentMatchView, invoicePaymentViews, openInvoiceReceivables, overdueInvoiceBalances, readInvoicePaymentReceiptPreview, RECEIVABLE_AGE_BANDS, renderInvoicePayments, renderInvoicePaymentControl, validateInvoicePaymentDraft, verifiedPaidInvoiceIds } from "./invoice-payments.js?v=phantom-live-20261221-418";
import { canRecordHistoricalInvoiceIssuance, canRecordInvoiceIssuance, invoiceStatusLabel, invoiceIssuanceToday, validInvoiceIssuedOn, renderInvoiceIssuance } from "./invoice-issuance.js?v=phantom-live-20261221-418";
import { checkedDocumentInvoiceReview, mountInvoiceComposer } from "./invoice-composer.js?v=phantom-live-20261221-418";
import { invoiceOriginalNumber, normalizeInvoiceOriginalNumber } from "./invoice-original-number.js?v=phantom-live-20261221-418";
import { canVoidSavedInvoice, invoiceVoidAction, renderInvoiceVoidForm, validInvoiceVoidReason, validInvoiceVoidedOn, invoiceVoidHistory } from "./invoice-void.js?v=phantom-live-20261221-418";
import { renderProjectInvoiceHandoff } from "./project-invoice-handoff.js?v=phantom-live-20261221-418";
import { mountInvoiceProjectLink } from "./invoice-project-link.js?v=phantom-live-20261221-418";
import { createScopedSelection, productStateHtml } from "./product-grammar.js?v=phantom-live-20261221-418";
import { clientBusinessHistoryView, renderClientBusinessHistory, validClientProjectTargetDate } from "./client-business-history.js?v=phantom-live-20261221-418";
import { renderStudioContacts } from "./studio-source-library.js?v=phantom-live-20261221-418";
import { mountProductionCorePanel } from "./production-core.js?v=phantom-live-20261221-418";
import { getEmailConnectionSnapshot } from "./connection-center.js?v=phantom-live-20261221-418";
import { cashFlowMarkup, financePrompt, projectFinanceOverview } from "./finance-overview.js?v=phantom-live-20261221-418";

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const title = (s) => String(s || "").replace(/\b\w/g, (c) => c.toUpperCase());

const chip = (status) => `<span class="chip chip-${esc(status)}">${esc(statusLabel(status))}</span>`;
const kv = (k, v) => `<div class="kv"><span>${esc(k)}</span><b>${v}</b></div>`;
const empty = (msg) => `<div class="ws-empty">${esc(msg)}</div>`;
const wsTag = (id) => (isAdmin() && currentWs() === "phantomforce") ? `<span class="ws-tag">${esc(wsName(id))}</span>` : "";
const memoryUi = { query: "", category: "all", brainOpen: false };
const leadsUi = { prompt: "", notice: "", selectedId: "", query: "", status: "all", segment: "all", page: 1, loadedOrg: "", loadingOrg: "", autopilot: null, researching: false };
let studioContactsController = null, studioContactsRoot = null;
const crmSelection = createScopedSelection("");
const proposalUi = { loadedTenant: "", loadingTenant: "", notice: "" };
const approvalUi = { loadedTenant: "", loadingTenant: "", runLoadedTenant: "", runLoadingTenant: "", notice: "", serverAudit: [], serverRuns: [] };
const auditUi = { orgId: "", state: "idle", events: [], error: "", refreshedAt: "", query: "" };
const financeUi = { loadedTenant: "", loadingTenant: "", ledgerVersion: 0, expenseDraft: null, expenseLinkDraft: null, invoicePaymentDraft: null, notice: "", serverSummary: null, scope: "", state: "idle", connectors: null, manualDraft: null, pendingTransaction: null, pendingImport: null, busy: false, denied:false,invoiceState:"idle",invoices:null,invoiceVersion:0,invoiceIssueDraft:null,invoiceVoidDraft:null,invoiceError:"",invoicePage:0,invoiceStatus:"all",invoiceAge:"all" };
const operatorUi = { followQuery: "", followFilter: "action", followPage: 1, clientId: "", clientQuery: "", auditQuery: "", notice: "" };
const relationshipsUi = {
  view: "leads", scope: "", editorOpen: false, editingId: "", settingsOpen: false,
  busy: false, importBusy: false, importReview: null,
};
const crmEmailUi = { scope: "", state: "checking", provider: "", message: "", loading: false };
const communicationServerSync = { scope: "", state: "idle", lastAt: 0, error: "" };
const workerUi = { filter: "all", notice: "", selectedId: "", tab: "overview", preview: null, view: "map" };
// Transient pan/zoom/search state for the fullscreen Workers "web" canvas -
// not persisted, resets whenever the user leaves and re-enters Web view.
// _needsFit is a one-shot flag: the actual fit measurement needs the web's
// nodes to exist in the DOM, so it's consumed in wireWorkerWeb() after render,
// not here.
const workerWebUi = { pan: { x: 0, y: 0 }, zoom: 1, search: "", _needsFit: true };
let workerWebEscapeHandler = null;
const workerRuntime = { state: "idle", workforce: null, error: "", scope: "", sequence: 0, controller: null, checkedAt: "" };
const workerRuntimeScope = () => { const account=session.get()||{};return JSON.stringify([currentTenantId(),session.token(),account.sessionId,account.userId,account.orgId,account.orgRole,account.role]); };
function invalidateWorkerRuntime() {
  workerRuntime.controller?.abort();
  Object.assign(workerRuntime,{state:"idle",workforce:null,error:"",checkedAt:"",controller:null,sequence:workerRuntime.sequence+1});
}
function ensureWorkerRuntimeScope() {
  const scope=workerRuntimeScope();
  if(workerRuntime.scope!==scope){invalidateWorkerRuntime();workerRuntime.scope=scope;}
  return scope;
}
for(const event of["pf:business-switch-start","pf:session-change","pagehide"])globalThis.window?.addEventListener?.(event,invalidateWorkerRuntime);
const LOCAL_CORE_WORKERS = [
  { name: "Phantom Router", note: "Command and workspace routing loaded" },
  { name: "Memory Keeper", note: "Local memory and receipts ready" },
  { name: "Safety Guard", note: "Approval and security rules loaded" },
];
const MEMORY_DAY = 86400000;

async function loadWorkerRuntime() {
  const scope=ensureWorkerRuntimeScope();
  if (workerRuntime.state === "loading") return;
  const sequence=++workerRuntime.sequence,controller=new AbortController(),account=session.get()||{};
  const current=()=>workerRuntime.scope===scope&&scope===workerRuntimeScope()&&sequence===workerRuntime.sequence;
  workerRuntime.controller=controller;
  workerRuntime.state = "loading";
  workerRuntime.error = "";
  workerRuntime.workforce = null;
  workerRuntime.checkedAt = "";
  try {
    const token = session.token();
    const response = await fetch("/phantom-ai/agents/status?window_hours=24", {
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "x-phantomforce-business": currentTenantId(), ...(account.sessionId ? {"x-phantomforce-session":account.sessionId} : {}) },
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(20_000)]),cache:"no-store",referrerPolicy:"no-referrer",
    });
    if(!current()){void response.body?.cancel().catch(()=>{});return;}
    if([401,403].includes(response.status)){void response.body?.cancel().catch(()=>{});throw new Error("Current access could not be verified. Reopen this workspace or sign in again.");}
    const payload = await response.json().catch(() => null);
    if(!current())return;
    if (!response.ok || payload?.ok!==true || !payload.workforce || !Array.isArray(payload.workforce.workers) || payload.workforce.workers.length>1000 || !payload.workforce.workers.every(worker=>worker&&typeof worker==="object"&&typeof worker.name==="string"&&worker.name.length<=300&&typeof worker.state==="string"&&worker.state.length<=80)) {
      throw new Error("Worker status is unavailable. Retry to check the current source.");
    }
    workerRuntime.workforce = payload.workforce;
    workerRuntime.checkedAt = new Date().toISOString();
    workerRuntime.state = "ready";
  } catch (error) {
    if(!current())return;
    workerRuntime.workforce = null;
    workerRuntime.state = "error";
    workerRuntime.error = error instanceof Error ? error.message : "Worker status is unavailable.";
  } finally {
    if(current())workerRuntime.controller=null;
  }
}

function bindActions(root, handlers) {
  root.querySelectorAll("[data-act]").forEach((el) => {
    el.addEventListener("click", () => {
      const fn = handlers[el.dataset.act];
      if (fn) fn(el.dataset.id, el);
    });
  });
}

const copyFeedback = new WeakMap();
async function copyText(el, text) {
  const prior = copyFeedback.get(el);
  clearTimeout(prior?.timer);
  const feedback = { original: prior?.original ?? el.textContent, timer: null };
  copyFeedback.set(el, feedback);
  let label = "Copied ✓";
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    label = "Could not copy";
  }
  if (copyFeedback.get(el) !== feedback) return;
  el.textContent = label;
  feedback.timer = setTimeout(() => {
    el.textContent = feedback.original;
    copyFeedback.delete(el);
  }, 1400);
}

/* =============================== LEADS =============================== */
function leadWorkspaceId() {
  if (isDatabaseSession() && activeOrgId()) return activeOrgId();
  return currentWs() === "phantomforce" ? "phantomforce" : currentWs();
}

function leadWorkspaceName(id = leadWorkspaceId()) {
  const match = (session?.get?.()?.memberships || []).find((member) => member.orgId === id || member.id === id);
  return match?.orgName || match?.name || wsName(id);
}

function workspaceCrmSettings(ws = leadWorkspaceId()) {
  store.state.crmSettings = store.state.crmSettings && typeof store.state.crmSettings === "object" ? store.state.crmSettings : {};
  store.state.crmSettings[ws] = { dailyPullTarget: 5, sourceMode: "manual", notes: "", brain: { kind: "phantomforce_org_crm_brain", version: 1 }, ...(store.state.crmSettings[ws] || {}) };
  return store.state.crmSettings[ws];
}

const CRM_VIEW_STORAGE_KEY = "pf.relationships.view.v1";
const CRM_DEFAULTS = Object.freeze({
  pipelineName: "Relationships",
  leadsLabel: "Leads",
  clientsLabel: "Active Clients",
  followupsLabel: "Follow-ups",
  defaultValue: 750,
  followUpDays: 3,
  defaultSource: "Manual CRM",
  defaultNextStep: "Qualify need, budget, and best contact path",
  defaultTags: [],
});

function cleanCrmLabel(value, fallback, max = 48) {
  return String(value || "").trim().slice(0, max) || fallback;
}

function relationshipPreferences(settings = workspaceCrmSettings()) {
  const saved = settings?.brain?.crmPreferences && typeof settings.brain.crmPreferences === "object"
    ? settings.brain.crmPreferences
    : {};
  return {
    pipelineName: cleanCrmLabel(saved.pipelineName, CRM_DEFAULTS.pipelineName, 70),
    leadsLabel: cleanCrmLabel(saved.leadsLabel, CRM_DEFAULTS.leadsLabel),
    clientsLabel: cleanCrmLabel(saved.clientsLabel, CRM_DEFAULTS.clientsLabel),
    followupsLabel: cleanCrmLabel(saved.followupsLabel, CRM_DEFAULTS.followupsLabel),
    defaultValue: Math.max(0, Math.min(100000000, Math.round(Number(saved.defaultValue ?? CRM_DEFAULTS.defaultValue) || 0))),
    followUpDays: Math.max(1, Math.min(365, Math.round(Number(saved.followUpDays ?? CRM_DEFAULTS.followUpDays) || CRM_DEFAULTS.followUpDays))),
    defaultSource: cleanCrmLabel(saved.defaultSource, CRM_DEFAULTS.defaultSource, 160),
    defaultNextStep: cleanCrmLabel(saved.defaultNextStep, CRM_DEFAULTS.defaultNextStep, 600),
    defaultTags: Array.isArray(saved.defaultTags)
      ? saved.defaultTags.map((tag) => String(tag || "").trim()).filter(Boolean).slice(0, 12)
      : [],
  };
}

function canEditRelationships() {
  return !isDatabaseSession() || canManageActiveOrg();
}

let crmUiEpoch = 0;
const crmPending = new Map(), crmFailures = new Map();
const clientWorkDrafts = new Map();
function crmUiScope(ws = leadWorkspaceId()) {
  if (ws !== leadWorkspaceId()) throw new Error("Open this contact's organization before saving changes.");
  return { ws, epoch: crmUiEpoch, database: isDatabaseSession(), native: isDatabaseSession() ? captureOrgCrmScope(ws) : null,
    signature: JSON.stringify([currentTenantId(), currentWs(), session.get?.(), session.token?.()]) };
}
function crmUiCurrent(scope) {
  return Boolean(scope && scope.epoch === crmUiEpoch && scope.ws === leadWorkspaceId() && scope.database === isDatabaseSession()
    && scope.signature === JSON.stringify([currentTenantId(), currentWs(), session.get?.(), session.token?.()]) && (!scope.database || isOrgCrmScopeCurrent(scope.native)));
}
function assertCrmUiScope(scope) { if (!crmUiCurrent(scope)) throw Object.assign(new Error("CRM organization or sign-in changed. Reopen this view."), { name: "AbortError" }); }
if (typeof window !== "undefined") for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) window.addEventListener(event, () => {
  crmUiEpoch++; crmPending.clear(); crmFailures.clear(); clientWorkDrafts.clear();
  relationshipsUi.editorValues = null; relationshipsUi.settingsValues = null;
  relationshipsUi.busy = false; relationshipsUi.importBusy = false; relationshipsUi.importReview = null;
  closeClientBusinessHistory();
  leadsUi.loadedOrg = ""; leadsUi.loadingOrg = ""; leadsUi.researching = false; leadsUi.notice = ''; leadsUi.prompt = ''; operatorUi.notice = ''; crmLoadRequest = null;
});
function bindCrmActions(el, handlers, scope) {
  bindActions(el, Object.fromEntries(Object.entries(handlers).map(([name, fn]) => [name, (...args) => { if (crmUiCurrent(scope)) return fn(...args); }])));
}
function crmFocus(form) {
  const active = typeof document !== "undefined" ? document.activeElement : null;
  return active && form?.contains(active) && active.name ? { form: form.matches?.('[data-crm-settings-form]') ? 'settings' : 'contact', name: active.name, start: active.selectionStart, end: active.selectionEnd } : null;
}
function crmFormValues(form) { return Object.fromEntries(new FormData(form).entries()); }
function restoreCrmForm(form, values) {
  if (!form || !values) return;
  form.querySelectorAll('[name]').forEach(field => { if (Object.hasOwn(values, field.name)) field.value = values[field.name]; });
}
function crmMutationMarkup() {
  const ws = leadWorkspaceId(), failures = [...crmFailures.entries()].filter(([, item]) => item.scope.ws === ws && crmUiCurrent(item.scope));
  return failures.length ? `<section class="ops-notice" role="alert" aria-label="CRM changes need attention">${failures.map(([key, item]) => `<p>${esc(item.message)} ${item.retryable ? `<button type="button" class="btn" data-crm-retry="${esc(key)}">Retry saved change</button>` : ''}</p>`).join('')}<button class="btn" type="button" data-crm-reload>Reload saved contacts</button></section>` : '';
}
function wireCrmMutations(el, rerender, scope) {
  el.querySelectorAll('[data-crm-retry]').forEach(button => button.addEventListener('click', () => {
    if (!crmUiCurrent(scope)) return; const failed = crmFailures.get(button.dataset.crmRetry); if (failed?.retryable) void runCrmMutation(failed.operation);
  }));
  el.querySelector('[data-crm-reload]')?.addEventListener('click', () => { if (!crmUiCurrent(scope)) return; leadsUi.loadedOrg = ''; leadsUi.reloadRequested = true; leadsUi.notice = 'Reloading saved CRM contacts. Review them before retrying an uncertain new contact.'; rerender(); });
  for (const operation of crmPending.values()) if (operation.scope.ws === scope.ws) {
    el.querySelectorAll('[data-id], [data-follow-consent]').forEach(control => { if ((control.dataset.id || control.dataset.followConsent) === operation.contactId) { control.disabled = true; control.setAttribute('aria-busy', 'true'); } });
  }
  if (relationshipsUi.busy) el.querySelectorAll('[data-crm-contact-form], [data-crm-settings-form]').forEach(form => form.querySelectorAll('input, select, textarea, button').forEach(control => { control.disabled = true; }));
  if (relationshipsUi.importBusy) el.querySelectorAll('[data-crm-import], [data-crm-import-pick]').forEach(control => { control.disabled = true; });
  if (crmFailures.get(`${scope.ws}:contact:new`)?.uncertain) { const form = el.querySelector('[data-crm-contact-form]'); if (form && !form.dataset.contactId) { const submit = form.querySelector('[type="submit"]'); if (submit) submit.disabled = true; } }
  const focus = relationshipsUi.restoreFocus;
  if (focus && crmUiCurrent(scope)) {
    relationshipsUi.restoreFocus = null;
    const form = el.querySelector(focus.form === 'settings' ? '[data-crm-settings-form]' : '[data-crm-contact-form]');
    const field = [...(form?.querySelectorAll('[name]') || [])].find(item => item.name === focus.name);
    field?.focus({ preventScroll: true }); if (typeof focus.start === 'number') { try { field?.setSelectionRange(focus.start, focus.end); } catch {} }
  }
}
async function runCrmMutation(operation) {
  const { scope, key, request, commit, rerender = () => {}, form = null } = operation;
  if (!crmUiCurrent(scope) || !canEditRelationships() || crmPending.has(key) || operation.create && crmFailures.get(key)?.uncertain) return { ok: false, stale: !crmUiCurrent(scope), busy: crmPending.has(key) };
  crmPending.set(key, operation); crmFailures.delete(key);
  if (form) relationshipsUi.busy = true;
  const focused = crmFocus(form);
  let acknowledged = false;
  rerender();
  try {
    const result = await request(); assertCrmUiScope(scope);
    if (!result?.ok) {
      const failure = Object.assign(new Error(typeof result?.error === 'string' ? result.error : 'CRM could not confirm this change.'), { result }); throw failure;
    }
    acknowledged = true;
    commit(result); assertCrmUiScope(scope); store.save();
    crmFailures.delete(key);
    return { ok: true, result };
  } catch (error) {
    if (!crmUiCurrent(scope)) return { ok: false, stale: true };
    const uncertainCreate = operation.create && (acknowledged || error.result?.uncertain || !error.result);
    const message = acknowledged ? 'The server acknowledged this change, but the local view could not be updated. Reload saved contacts before making another change.' : uncertainCreate ? 'Attention: the new contact response was not confirmed. Reload saved contacts and check for it before creating another. The intended contact is retained.' : `CRM change was not saved: ${error.message || 'try again'}. The intended edit is retained.`;
    crmFailures.set(key, { scope, operation, message, uncertain: uncertainCreate || acknowledged, retryable: !acknowledged && !uncertainCreate && ![401, 403].includes(error.result?.status) });
    leadsUi.notice = message;
    return { ok: false, error, uncertain: uncertainCreate };
  } finally {
    if (crmPending.get(key) === operation) crmPending.delete(key);
    if (crmUiCurrent(scope)) {
      if (form) relationshipsUi.busy = false;
      if (focused) relationshipsUi.restoreFocus = focused;
      rerender();
    }
  }
}
function patchCrmLead(lead, patch, { scope, rerender, category = 'Relationships', activity = '', after } = {}) {
  if (!lead || !scope || lead.ws !== scope.ws || !crmUiCurrent(scope)) return Promise.resolve({ ok: false, stale: true });
  const id = lead.id, changes = structuredClone(patch), beforeVersion = lead.updatedAt || '';
  return runCrmMutation({ key: `${scope.ws}:contact:${id}`, contactId: id, scope, rerender,
    request: () => {
      assertCrmUiScope(scope);
      const current = store.state.leads.find(row => row.id === id && row.ws === scope.ws);
      if (!current || beforeVersion && current.updatedAt && current.updatedAt !== beforeVersion) return { ok: false, status: 409, error: 'This contact changed. Reload it before applying the retained change.' };
      return scope.database ? updateOrgCrmContact(id, changes, { scope: scope.native }) : { ok: true, contact: { ...crmPayload(current), ...changes, id, ws: scope.ws } };
    },
    commit: result => {
      const target = store.state.leads.find(row => row.id === id && row.ws === scope.ws);
      if (!target || result.contact.id !== id || result.contact.ws !== scope.ws) throw new Error('The original contact is no longer available. Reload CRM.');
      if (target.updatedAt && result.contact.updatedAt && Date.parse(target.updatedAt) > Date.parse(result.contact.updatedAt)) throw new Error('A newer contact is already visible. Reload before applying another change.');
      applyContactView(target, result.contact, scope.ws);
      after?.(target);
      if (activity) pushActivity(category, typeof activity === 'function' ? activity(target) : activity, scope.ws);
      leadsUi.notice = scope.database ? 'CRM change saved to this organization.' : 'CRM change saved locally in this browser. No server change was made.';
    },
  });
}

function syncRelationshipUiScope(ws) {
  const key = JSON.stringify([ws, crmUiEpoch, session.get?.(), session.token?.()]);
  if (relationshipsUi.scope === key) return;
  if (relationshipsUi.scope) { leadsUi.notice = ''; leadsUi.prompt = ''; operatorUi.notice = ''; }
  relationshipsUi.scope = key;
  relationshipsUi.editorValues = null; relationshipsUi.settingsValues = null; relationshipsUi.restoreFocus = null;
  const savedView = workspaceStorageGetItem(CRM_VIEW_STORAGE_KEY, { migrateGlobal: false });
  relationshipsUi.view = ["leads", "clients", "followups"].includes(savedView) ? savedView : "leads";
  relationshipsUi.editorOpen = false;
  relationshipsUi.editingId = "";
  relationshipsUi.settingsOpen = false;
  relationshipsUi.busy = false;
  relationshipsUi.importBusy = false;
  relationshipsUi.importReview = null;
  leadsUi.autopilot = null;
  leadsUi.researching = false;
  leadsUi.query = "";
  leadsUi.status = "all";
  operatorUi.followQuery = "";
  operatorUi.clientId = "";
  operatorUi.clientQuery = "";
}

function setRelationshipView(view) {
  relationshipsUi.view = ["leads", "clients", "followups"].includes(view) ? view : "leads";
  workspaceStorageSetItem(CRM_VIEW_STORAGE_KEY, relationshipsUi.view);
}

export function focusChicagoShotsClient(contactId) {
  if (currentTenantId() !== "client-chicagoshots" || leadWorkspaceId() !== "client-chicagoshots" ||
      typeof contactId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(contactId)) return false;
  syncRelationshipUiScope("client-chicagoshots");
  setRelationshipView("clients");
  operatorUi.clientId = contactId;
  operatorUi.clientQuery = "";
  return true;
}

function crmDateInput(value) {
  const time = new Date(value || 0);
  return Number.isFinite(time.getTime()) ? time.toISOString().slice(0, 10) : "";
}

function crmDueIso(value) {
  const clean = String(value || "").trim();
  if (!clean) return null;
  const date = new Date(`${clean}T12:00:00`);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function splitCrmList(value, max = 30) {
  return [...new Set(String(value || "").split(/[,\n]/u).map((item) => item.trim()).filter(Boolean))].slice(0, max);
}

function contactEditorHtml(contact, prefs, canEdit) {
  const editing = Boolean(contact?.id);
  const source = contact || {};
  const consent = editing ? leadConsentStatus(source) : "unknown";
  const socials = source.socials || {};
  return `<section class="crm-editor" aria-label="${editing ? "Edit relationship" : "New relationship"}">
    <header class="crm-panel-head">
      <div><p>ACCOUNT-SCOPED RECORD</p><h3>${editing ? `Edit ${esc(source.name || source.company || "contact")}` : "Add a relationship"}</h3><span>Saved only to ${esc(leadWorkspaceName())}. Required fields are marked.</span></div>
      <button class="btn btn-quiet" type="button" data-crm-editor-close>Close</button>
    </header>
    <form class="crm-contact-form" data-crm-contact-form data-contact-id="${esc(source.id || "")}">
      <div class="crm-form-grid">
        <label><span>Name *</span><input name="name" required maxlength="160" value="${esc(source.name || "")}" placeholder="Contact name" /></label>
        <label><span>Company / organization</span><input name="company" maxlength="180" value="${esc(source.company || "")}" placeholder="Business or brand" /></label>
        <label><span>Email</span><input name="email" type="email" maxlength="200" value="${esc(source.email || "")}" placeholder="name@company.com" /></label>
        <label><span>Phone</span><input name="phone" maxlength="80" value="${esc(source.phone || "")}" placeholder="Phone number" /></label>
        <label><span>Stage</span><select name="status">${[["new", "New lead"], ["follow-up", "Follow-up"], ["proposal", "Proposal out"], ["won", "Active client"], ["lost", "Lost / archived"]].map(([value, label]) => `<option value="${value}" ${(source.status || "new") === value ? "selected" : ""}>${label}</option>`).join("")}</select></label>
        <label><span>Relationship value</span><input name="value" type="number" min="0" max="100000000" step="1" value="${esc(source.value ?? prefs.defaultValue)}" /></label>
        <label><span>Next follow-up</span><input name="due" type="date" value="${esc(crmDateInput(source.due || new Date(Date.now() + prefs.followUpDays * 86400000)))}" /></label>
        <label><span>Source</span><input name="source" maxlength="160" value="${esc(source.source || prefs.defaultSource)}" placeholder="Referral, website, event..." /></label>
        <label class="crm-form-wide"><span>Next step</span><input name="next" maxlength="600" value="${esc(source.next || prefs.defaultNextStep)}" /></label>
        <label><span>Website</span><input name="website" maxlength="400" value="${esc(source.website || "")}" placeholder="company.com" /></label>
        <label><span>Outreach permission</span><select name="consent">${[["unknown", "Unknown — drafts only"], ["opt-in", "Confirmed opt-in"], ["opt-out", "Do not contact"]].map(([value, label]) => `<option value="${value}" ${consent === value ? "selected" : ""}>${label}</option>`).join("")}</select></label>
        <label><span>Instagram</span><input name="instagram" maxlength="300" value="${esc(socials.instagram || "")}" placeholder="@handle" /></label>
        <label><span>TikTok</span><input name="tiktok" maxlength="300" value="${esc(socials.tiktok || "")}" placeholder="@handle" /></label>
        <label><span>LinkedIn</span><input name="linkedin" maxlength="300" value="${esc(socials.linkedin || "")}" placeholder="Handle or URL" /></label>
        <label><span>Facebook</span><input name="facebook" maxlength="300" value="${esc(socials.facebook || "")}" placeholder="Handle or URL" /></label>
        <label><span>X</span><input name="x" maxlength="300" value="${esc(socials.x || "")}" placeholder="@handle" /></label>
        <label class="crm-form-wide"><span>Tags</span><input name="tags" maxlength="500" value="${esc((source.tags || prefs.defaultTags).filter((tag) => !/^consent:/iu.test(tag)).join(", "))}" placeholder="vip, wedding, referral" /></label>
        <label class="crm-form-wide"><span>Notes</span><textarea name="notes" maxlength="4000" rows="4" placeholder="Context, needs, preferences, and history">${esc(source.notes || "")}</textarea></label>
      </div>
      <footer><span>${canEdit ? "Changes are isolated to this organization." : "You have read-only access in this organization."}</span><button class="btn btn-primary" type="submit" ${!canEdit || relationshipsUi.busy ? "disabled" : ""}>${relationshipsUi.busy ? "Saving..." : editing ? "Save relationship" : "Create relationship"}</button></footer>
    </form>
  </section>`;
}

function relationshipSettingsHtml(settings, prefs, canEdit) {
  const autopilot = settings?.brain?.autopilot && typeof settings.brain.autopilot === "object" ? settings.brain.autopilot : {};
  return `<section class="crm-editor crm-settings-panel" aria-label="CRM customization">
    <header class="crm-panel-head"><div><p>ORGANIZATION CRM SETTINGS</p><h3>Make this CRM yours</h3><span>These labels and defaults follow ${esc(leadWorkspaceName())}, not the browser or another customer.</span></div><button class="btn btn-quiet" type="button" data-crm-settings-close>Close</button></header>
    <form class="crm-contact-form" data-crm-settings-form>
      <div class="crm-form-grid">
        <label><span>CRM name</span><input name="pipelineName" maxlength="70" value="${esc(prefs.pipelineName)}" /></label>
        <label><span>Lead view label</span><input name="leadsLabel" maxlength="48" value="${esc(prefs.leadsLabel)}" /></label>
        <label><span>Client view label</span><input name="clientsLabel" maxlength="48" value="${esc(prefs.clientsLabel)}" /></label>
        <label><span>Follow-up view label</span><input name="followupsLabel" maxlength="48" value="${esc(prefs.followupsLabel)}" /></label>
        <label><span>Default relationship value</span><input name="defaultValue" type="number" min="0" max="100000000" step="1" value="${prefs.defaultValue}" /></label>
        <label><span>Default follow-up days</span><input name="followUpDays" type="number" min="1" max="365" step="1" value="${prefs.followUpDays}" /></label>
        <label><span>Daily research target</span><input name="dailyPullTarget" type="number" min="1" max="2000" step="1" value="${Number(settings.dailyPullTarget || 5)}" /></label>
        <label><span>Default source</span><input name="defaultSource" maxlength="160" value="${esc(prefs.defaultSource)}" /></label>
        <label class="crm-form-wide"><span>Default next step</span><input name="defaultNextStep" maxlength="600" value="${esc(prefs.defaultNextStep)}" /></label>
        <label class="crm-form-wide"><span>Default tags</span><input name="defaultTags" maxlength="500" value="${esc(prefs.defaultTags.join(", "))}" placeholder="priority, referral, local" /></label>
        <label><span>Autopilot mode</span><select name="autopilotEnabled"><option value="true" ${autopilot.enabled === true ? "selected" : ""}>Exception-only autopilot</option><option value="false" ${autopilot.enabled === true ? "" : "selected"}>Off</option></select></label>
        <label><span>Sending inbox</span><select name="autopilotEmailProvider"><option value="gmail" ${autopilot.preferredEmailProvider === "outlook" ? "" : "selected"}>Gmail</option><option value="outlook" ${autopilot.preferredEmailProvider === "outlook" ? "selected" : ""}>Outlook</option></select></label>
        <label><span>Daily automatic send limit</span><input name="autopilotDailyLimit" type="number" min="1" max="25" value="${Math.max(1, Math.min(25, Number(autopilot.dailySendLimit || 10)))}" /></label>
        <label><span>Automatic follow-up delay</span><input name="autopilotFollowUpDays" type="number" min="2" max="30" value="${Math.max(2, Math.min(30, Number(autopilot.followUpAfterDays || 5)))}" /></label>
        <label><span>Automatic follow-ups</span><select name="autopilotMaxFollowUps">${[[0, "None"], [1, "1 follow-up"], [2, "2 follow-ups"]].map(([value, label]) => `<option value="${value}" ${Number(autopilot.maxFollowUps ?? 1) === value ? "selected" : ""}>${label}</option>`).join("")}</select></label>
        <label><span>Outreach eligibility</span><select name="autopilotPermissionMode"><option value="public-business" ${autopilot.permissionMode === "public-business" ? "selected" : ""}>Published business emails</option><option value="opt-in-only" ${autopilot.permissionMode === "public-business" ? "" : "selected"}>Confirmed opt-in only</option></select></label>
        <label><span>Sender name</span><input name="autopilotSenderName" maxlength="120" value="${esc(autopilot.senderName || "")}" placeholder="Your name" /></label>
        <label><span>Sender business</span><input name="autopilotSenderBusiness" maxlength="120" value="${esc(autopilot.senderBusiness || "")}" placeholder="Business name" /></label>
        <label><span>Business website</span><input name="autopilotSenderWebsite" maxlength="300" value="${esc(autopilot.senderWebsite || "")}" placeholder="https://example.com" /></label>
        <label class="crm-form-wide"><span>Valid physical postal address</span><input name="autopilotPostalAddress" maxlength="300" value="${esc(autopilot.senderPostalAddress || "")}" placeholder="Street, registered PO Box/private mailbox, city, region, postal code" /></label>
        <p class="crm-form-wide ws-note">Autopilot runs under your standing account policy, adds business identification and opt-out instructions, stops on opt-outs or bounces, and surfaces replies as exceptions. Gmail/Outlook and signed delivery webhooks must be connected once.</p>
      </div>
      <footer><span>${canEdit ? "One configuration per organization." : "Only an organization manager can change CRM settings."}</span><button class="btn btn-primary" type="submit" ${!canEdit || relationshipsUi.busy ? "disabled" : ""}>${relationshipsUi.busy ? "Saving..." : "Save CRM settings"}</button></footer>
    </form>
  </section>`;
}

function relationshipFormPayload(form, existing = null) {
  const data = new FormData(form);
  const status = ["new", "follow-up", "proposal", "won", "lost"].includes(String(data.get("status"))) ? String(data.get("status")) : "new";
  const consent = ["unknown", "opt-in", "opt-out"].includes(String(data.get("consent"))) ? String(data.get("consent")) : "unknown";
  return {
    name: String(data.get("name") || "").trim(),
    organization: String(data.get("company") || "").trim(),
    email: String(data.get("email") || "").trim(),
    phone: String(data.get("phone") || "").trim(),
    status,
    type: status === "won" ? "client" : "prospect",
    value: Math.max(0, Math.min(100000000, Math.round(Number(data.get("value")) || 0))),
    nextStep: String(data.get("next") || "").trim(),
    notes: String(data.get("notes") || "").trim(),
    source: String(data.get("source") || "Manual CRM").trim(),
    website: String(data.get("website") || "").trim(),
    avatarUrl: existing?.avatarUrl || "",
    socials: {
      instagram: normalizeSocialHandle(data.get("instagram")),
      tiktok: normalizeSocialHandle(data.get("tiktok")),
      linkedin: String(data.get("linkedin") || "").trim(),
      facebook: String(data.get("facebook") || "").trim(),
      x: normalizeSocialHandle(data.get("x")),
    },
    tags: [...splitCrmList(data.get("tags")), `consent:${consent}`],
    fitScore: existing?.fitScore ?? null,
    qualification: existing?.qualification || [],
    outreach: existing?.outreach || "",
    crmStage: status === "won" ? "Active Client" : status === "proposal" ? "Proposal" : status === "lost" ? "Archived" : status === "follow-up" ? "Follow-up" : "Prospect",
    dueAt: crmDueIso(data.get("due")),
    lastTouchAt: existing?.lastTouch || null,
  };
}

function applyContactView(target, view, ws) {
  Object.assign(target, view, {
    ws,
    company: view.company ?? view.organization ?? "",
    next: view.next ?? view.nextStep ?? "",
    due: view.due ?? view.dueAt ?? "",
    lastTouch: view.lastTouch ?? view.lastTouchAt ?? "",
  });
  return target;
}

function csvCell(value) {
  return `"${String(value ?? "").replace(/"/gu, '""')}"`;
}

function exportRelationshipCsv(records, orgName) {
  const fields = ["name", "company", "email", "phone", "status", "value", "next", "due", "source", "website", "tags", "notes"];
  const rows = [fields.join(","), ...records.map((record) => fields.map((field) => csvCell(field === "tags" ? (record.tags || []).join("; ") : record[field])).join(","))];
  const blob = new Blob([rows.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `${String(orgName || "organization").toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/^-|-$/gu, "") || "organization"}-relationships.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function parseRelationshipCsv(text, limit = 500) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"' && quoted && text[index + 1] === '"') { cell += '"'; index += 1; }
    else if (char === '"') quoted = !quoted;
    else if (char === "," && !quoted) { row.push(cell); cell = ""; }
    else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      row.push(cell); if (row.some((value) => value.trim())) rows.push(row); row = []; cell = "";
    } else cell += char;
  }
  row.push(cell); if (row.some((value) => value.trim())) rows.push(row);
  if (rows.length < 2) return [];
  const headers = rows.shift().map((value) => value.trim().toLowerCase().replace(/\s+/gu, ""));
  const pick = (record, ...names) => names.map((name) => record[headers.indexOf(name)]).find((value) => value !== undefined) || "";
  return rows.slice(0, limit).map((record) => {
    const statusRaw = pick(record, "status", "stage").toLowerCase();
    const status = statusRaw.includes("client") || statusRaw === "won" ? "won" : statusRaw.includes("proposal") ? "proposal" : statusRaw.includes("follow") ? "follow-up" : statusRaw.includes("lost") || statusRaw.includes("archive") ? "lost" : "new";
    return {
      name: pick(record, "name", "contact", "contactname").trim(),
      organization: pick(record, "company", "organization", "business").trim(),
      email: pick(record, "email").trim(), phone: pick(record, "phone", "mobile").trim(), status,
      type: status === "won" ? "client" : "prospect",
      value: Math.max(0, Math.round(Number(pick(record, "value", "dealvalue").replace(/[^0-9.-]/gu, "")) || 0)),
      nextStep: pick(record, "next", "nextstep").trim(), notes: pick(record, "notes", "note").trim(),
      source: pick(record, "source").trim() || "CSV import", website: pick(record, "website", "url").trim(), avatarUrl: "", socials: {},
      tags: [...splitCrmList(pick(record, "tags").replace(/;/gu, ",")), "consent:unknown"], qualification: [], outreach: "",
      crmStage: status === "won" ? "Active Client" : status === "proposal" ? "Proposal" : "Prospect",
      dueAt: crmDueIso(pick(record, "due", "duedate")), lastTouchAt: null,
    };
  }).filter((record) => record.name);
}

function chicagoShotsImportReviewMarkup() {
  const review = relationshipsUi.importReview;
  if (!review) return "";
  const busy = relationshipsUi.importBusy;
  const planned = review.preview?.rows || [];
  const newCount = planned.filter(row => row.status === "new").length;
  const labels = { new: "New", existing: "Existing", duplicate: "Duplicate in file" };
  return `<section class="crm-editor" data-crm-import-review aria-label="Review ChicagoShots CRM import" aria-busy="${busy}">
    <h3 tabindex="-1">Review ChicagoShots CRM import</h3>
    <p>${esc(review.fileName)}</p>
    ${leadsUi.notice ? `<p role="status">${esc(leadsUi.notice)}</p>` : ""}
    ${review.preview ? `
      <p>${newCount} new · ${planned.length - newCount} skipped</p>
      <ul>${planned.map((row, index) => {
        const input = review.rows[index];
        const company = row.organization === row.name ? "" : row.organization;
        const details = [row.name, company, input.email, input.type === "client" ? "Client" : "Prospect"].filter(Boolean);
        return `<li>${details.map(esc).join(" · ")} · <strong>${labels[row.status]}</strong></li>`;
      }).join("")}</ul>
    ` : ""}
    <div class="crm-overview-actions">
      ${review.preview && newCount ? `<button type="button" class="btn btn-primary" data-crm-import-apply ${busy ? "disabled" : ""}>Import ${newCount} into ChicagoShots</button>` : ""}
      ${!review.preview ? `<button type="button" class="btn" data-crm-import-refresh ${busy ? "disabled" : ""}>Refresh preview</button>` : ""}
      <button type="button" class="btn" data-crm-import-cancel ${busy ? "disabled" : ""}>${review.preview && !newCount ? "Close" : "Cancel"}</button>
    </div>
  </section>`;
}

async function loadChicagoShotsImportPreview(review, scope, repaint) {
  relationshipsUi.importBusy = true;
  leadsUi.notice = "Checking these rows against saved ChicagoShots contacts.";
  repaint();
  try {
    const result = await previewChicagoShotsCrmImport(review.rows, { scope: scope.native });
    assertCrmUiScope(scope);
    if (!result.ok) {
      leadsUi.notice = result.status === 400
        ? "One or more CSV rows contain invalid data. Check the file and choose it again."
        : "Could not check the CSV against saved contacts. Refresh the preview to try again.";
      return;
    }
    review.preview = result;
    leadsUi.notice = result.rows.some(row => row.status === "new") ? "" : "All rows already exist or repeat another row in this file.";
  } catch {
    if (crmUiCurrent(scope)) leadsUi.notice = "Could not check the CSV against saved contacts. Refresh the preview to try again.";
  } finally {
    if (crmUiCurrent(scope)) {
      relationshipsUi.importBusy = false;
      repaint();
    }
  }
}

function normalizeSocialHandle(value) {
  return String(value || "").trim().replace(/^@+/, "");
}

function socialUrl(platform, handle) {
  const h = normalizeSocialHandle(handle);
  if (!h) return "";
  const urls = {
    instagram: `https://www.instagram.com/${encodeURIComponent(h)}/`,
    tiktok: `https://www.tiktok.com/@${encodeURIComponent(h)}`,
    x: `https://x.com/${encodeURIComponent(h)}`,
    linkedin: /^https?:\/\//i.test(h) ? h : `https://www.linkedin.com/in/${encodeURIComponent(h)}/`,
    facebook: /^https?:\/\//i.test(h) ? h : `https://www.facebook.com/${encodeURIComponent(h)}`,
    website: /^https?:\/\//i.test(h) ? h : `https://${h}`,
  };
  return urls[platform] || "";
}

function socialAvatarUrl(contact) {
  const socials = contact?.socials || {};
  const explicit = String(contact?.avatarUrl || contact?.profileImageUrl || "").trim();
  if (/^https?:\/\//i.test(explicit)) return explicit;
  const instagram = normalizeSocialHandle(socials.instagram);
  if (instagram) return `https://unavatar.io/instagram/${encodeURIComponent(instagram)}`;
  const x = normalizeSocialHandle(socials.x || socials.twitter);
  if (x) return `https://unavatar.io/x/${encodeURIComponent(x)}`;
  const tiktok = normalizeSocialHandle(socials.tiktok);
  if (tiktok) return `https://unavatar.io/tiktok/${encodeURIComponent(tiktok)}`;
  const linkedin = normalizeSocialHandle(socials.linkedin);
  if (linkedin && !/^https?:\/\//i.test(linkedin)) return `https://unavatar.io/linkedin/${encodeURIComponent(linkedin)}`;
  const website = String(contact?.website || socials.website || "").replace(/^https?:\/\//i, "").split("/")[0];
  if (website) return `https://unavatar.io/${encodeURIComponent(website)}`;
  return "";
}

function crmAvatar(contact) {
  const url = socialAvatarUrl(contact);
  if (url) return `<img src="${esc(url)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" />`;
  const label = String(contact.name || contact.company || "?").trim().slice(0, 2).toUpperCase();
  return `<span>${esc(label)}</span>`;
}

function leadSocialLinks(lead) {
  const socials = lead.socials || {};
  const entries = [
    ["instagram", "IG", socials.instagram],
    ["tiktok", "TikTok", socials.tiktok],
    ["x", "X", socials.x],
    ["linkedin", "LinkedIn", socials.linkedin],
    ["facebook", "FB", socials.facebook],
    ["website", "Web", socials.website || lead.website],
  ].filter(([, , handle]) => normalizeSocialHandle(handle));
  return entries.map(([platform, label, handle]) => `<a href="${esc(socialUrl(platform, handle))}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`).join("");
}

function crmPayload(lead) {
  return {
    name: lead.name || lead.company || "Untitled contact",
    organization: lead.company || "",
    email: lead.email || "",
    phone: lead.phone || "",
    status: lead.status || "new",
    type: lead.type || "prospect",
    value: Number(lead.value || 0),
    nextStep: lead.next || "",
    notes: lead.notes || "",
    source: lead.source || "Easy CRM",
    website: lead.website || "",
    avatarUrl: lead.avatarUrl || "",
    socials: lead.socials || {},
    tags: lead.tags || [],
    fitScore: lead.fitScore ?? null,
    qualification: lead.qualification || [],
    outreach: lead.outreach || "",
    crmStage: lead.crmStage || "Prospect",
    dueAt: lead.due || null,
    lastTouchAt: lead.lastTouch || null,
  };
}

let crmLoadRequest = null;

export function invalidateOrgCrmCache(ws) {
  if (leadsUi.loadedOrg === ws) leadsUi.loadedOrg = "";
  if (crmLoadRequest?.workspace === ws) {
    crmLoadRequest = null;
    leadsUi.loadingOrg = "";
  }
}

function syncServerCrm(ws, rerender) {
  if (!isDatabaseSession() || leadsUi.loadedOrg === ws || leadsUi.loadingOrg === ws) return;
  const scope = crmUiScope(ws), request = { workspace: ws, scope };
  crmLoadRequest = request;
  leadsUi.loadingOrg = ws;
  fetchOrgCrm({ scope: scope.native }).then((payload) => {
    if (crmLoadRequest !== request || !crmUiCurrent(scope)) return;
    if (!payload?.ok) { leadsUi.loadedOrg = ws; leadsUi.notice = 'Saved CRM contacts could not be refreshed. Earlier records have not been confirmed current.'; rerender(); return; }
    const other = store.state.leads.filter((lead) => lead.ws !== ws);
    store.state.leads = [...(payload.contacts || []), ...other];
    store.state.crmSettings[ws] = payload.settings || workspaceCrmSettings(ws);
    leadsUi.autopilot = payload.autopilot && typeof payload.autopilot === "object" ? payload.autopilot : null;
    leadsUi.loadedOrg = ws;
    if (leadsUi.reloadRequested) { leadsUi.reloadRequested = false; for (const [key, failure] of crmFailures) if (failure.scope === scope || failure.scope.ws === ws && crmUiCurrent(failure.scope) && failure.uncertain) crmFailures.delete(key); }
    store.save();
    rerender();
  }).catch(() => {
    if (crmLoadRequest === request && crmUiCurrent(scope)) { leadsUi.loadedOrg = ws; leadsUi.notice = "Saved CRM contacts could not be refreshed. Earlier records have not been confirmed current."; rerender(); }
  }).finally(() => {
    if (crmLoadRequest === request) {
      crmLoadRequest = null;
      leadsUi.loadingOrg = "";
    }
  });
}

function syncCrmSelectionScope(ws) {
  if (crmSelection.switchScope(ws)) leadsUi.selectedId = "";
  if (leadsUi.selectedId && !crmSelection.has(leadsUi.selectedId)) crmSelection.replace([leadsUi.selectedId]);
}

function setCrmSelection(id) {
  leadsUi.selectedId = String(id || "");
  crmSelection.replace(leadsUi.selectedId ? [leadsUi.selectedId] : []);
}

async function applyCrmCommand(prompt, scope, rerender) {
  const settings = structuredClone(workspaceCrmSettings(scope.ws));
  const amount = String(prompt || "").match(/\b(?:pull|find|add|get)\s+(\d{1,5})\b/i)?.[1];
  const perDay = /\b(per|a|each)\s+day\b|\bdaily\b/i.test(prompt);
  if (!amount || !perDay) return "";
  settings.dailyPullTarget = Math.max(1, Math.min(2000, Number(amount)));
  settings.sourceMode = "daily";
  settings.brain = {
    ...(settings.brain || {}),
    kind: "phantomforce_org_crm_brain",
    version: 1,
    dailyPullTarget: settings.dailyPullTarget,
    lastNaturalCommand: String(prompt || "").trim(),
    updatedAt: new Date().toISOString(),
  };
  const result = await runCrmMutation({ key: `${scope.ws}:settings`, scope, rerender,
    request: () => scope.database ? saveOrgCrmSettings(settings, { scope: scope.native }) : { ok: true, settings },
    commit: result => { if (!result.settings) throw new Error('Saved settings were not returned.'); store.state.crmSettings[scope.ws] = result.settings; leadsUi.notice = `Daily client pull saved${scope.database ? '' : ' locally in this browser'}: ${settings.dailyPullTarget.toLocaleString()} for ${leadWorkspaceName(scope.ws)}.`; },
  });
  return result.ok ? leadsUi.notice : '';
}

function crmPullIntent(prompt) {
  const text = String(prompt || "").trim();
  const isDiscoveryRequest = /\b(find|add|build|create|start|research|discover|source|pull|get)\b/i.test(text)
    && /\b(clients?|leads?|prospects?|contacts?|businesses?|organizations?|companies?|owners?|creators?|schools?|gyms?|coaches?)\b/i.test(text);
  if (!isDiscoveryRequest) return null;
  const requestedAmount = text.match(/\b(?:pull|find|add|get|build|create|start|research|discover|source)?\s*(\d{1,5})\b/i)?.[1];
  const count = requestedAmount ? Number(requestedAmount) : Number(workspaceCrmSettings().dailyPullTarget || 5);
  const audience = text
    .replace(/\b(?:pull|find|add|get|build|create|start|research|discover|source)\s+\d{1,5}\s*(?:new\s+)?/i, "")
    .replace(/\b(?:pull|find|add|get|build|create|start|research|discover|source)\b/gi, "")
    .replace(/\b(?:clients?|leads?|prospects?|contacts?)\b/gi, "")
    .replace(/\b(?:a|an|the|list|base|of|who|could|might|would|consider|use|using)\b/gi, "")
    .replace(/\b(?:per|a|each)\s+day\b|\bdaily\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return { count: Math.max(1, Math.min(2000, count)), audience: audience || "local businesses", prompt: text };
}

function leadDraftText(lead) {
  if (!lead) return "No lead selected.";
  return [
    `Prospect: ${lead.company}`,
    `Angle: ${lead.notes || lead.next}`,
    `Next: ${lead.next}`,
    lead.outreach ? `Draft opener: ${lead.outreach}` : "",
    "Nothing sends until you approve it.",
  ].filter(Boolean).join("\n");
}

function chicagoShotsPitchText(lead) {
  const safeGreetingName = (value) => /^[\p{L}\p{N}][\p{L}\p{M}\p{N} &'\u2019()-]{0,79}$/u.test(value);
  const name = String(lead.name || "").trim();
  const company = String(lead.company || lead.organization || "").trim();
  const contact = name.split(" ")[0];
  const recipient = safeGreetingName(name) && name.toLowerCase() !== company.toLowerCase()
    ? contact
    : safeGreetingName(company) ? `${company} team` : "there";
  const sports = (lead.tags || []).some((tag) => String(tag).toLowerCase() === "lane:sports-fitness");
  const portfolio = sports ? "https://chicagoshots.com/sports/" : "https://chicagoshots.com/portfolio/";
  const question = sports
    ? "What does your program need from an outside media partner this season, if anything?"
    : "What are you looking for from a media partner, if anything?";
  const workIntro = sports
    ? "Here are examples of ChicagoShots sports media work:"
    : "Here are examples of ChicagoShots work:";
  return [`Hi ${recipient},`, `${workIntro}\n${portfolio}`, question, "ChicagoShots"].join("\n\n");
}

function leadConsentStatus(lead) {
  const tag = (lead?.tags || []).find((item) => /^consent:/i.test(String(item)));
  return tag ? String(tag).split(":").slice(1).join(":").toLowerCase() : "unknown";
}

function setLeadConsentStatus(lead, status) {
  if (!lead) return;
  lead.tags = (lead.tags || []).filter((item) => !/^consent:/i.test(String(item)));
  lead.tags.push(`consent:${status}`);
}

function filteredCrmContacts() {
  const ws = leadWorkspaceId();
  let leads = store.state.leads.filter((lead) => lead.ws === ws && !isActiveClient(lead));
  if (leadsUi.status !== "all") leads = leads.filter((lead) => lead.status === leadsUi.status);
  if (leadsUi.segment !== "all") leads = leads.filter((lead) => (lead.tags || []).some((tag) => String(tag).toLowerCase() === `lane:${leadsUi.segment}`));
  const q = leadsUi.query.trim().toLowerCase();
  if (q) {
    leads = leads.filter((lead) => `${lead.name} ${lead.company} ${lead.email || ""} ${lead.phone || ""} ${lead.website || ""} ${Object.values(lead.socials || {}).join(" ")} ${(lead.tags || []).join(" ")}`.toLowerCase().includes(q));
  }
  return leads;
}

function crmLane(lead) {
  const tag = (lead?.tags || []).find((item) => /^lane:/i.test(String(item)));
  return tag ? String(tag).split(":").slice(1).join(":") : "general";
}

function crmLaneLabel(lead) {
  return crmLane(lead).replaceAll("-", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function crmSourceRecordUrl(lead) {
  const direct = String(lead?.socials?.source || "").trim();
  if (/^https:\/\/www\.openstreetmap\.org\/(?:node|way|relation)\/\d+$/iu.test(direct)) return direct;
  const noteMatch = String(lead?.notes || "").match(/https:\/\/www\.openstreetmap\.org\/(?:node|way|relation)\/\d+/iu);
  return noteMatch?.[0] || "";
}

function crmOfficialWebsiteSourceUrl(lead) {
  const direct = String(lead?.socials?.officialWebsiteSource || "").trim();
  if (/^https?:\/\//iu.test(direct)) return direct;
  const noteMatch = String(lead?.notes || "").match(/Official website evidence:\s*(https?:\/\/[^\s]+)/iu);
  return noteMatch?.[1] || "";
}

function crmEvidenceSignals(lead) {
  const socialCount = Object.entries(lead?.socials || {}).filter(([key, value]) => !["source", "website", "officialWebsiteSource"].includes(key) && String(value || "").trim()).length;
  return [
    lead?.email ? "email" : "",
    lead?.phone ? "phone" : "",
    lead?.website ? "website" : "",
    socialCount ? `${socialCount} social${socialCount === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
}

function isActiveClient(lead) {
  const type = String(lead?.type || "").toLowerCase();
  const stage = String(lead?.crmStage || "").toLowerCase();
  return lead?.status === "won" || type === "client" || type === "active-client" || /^(active )?(client|customer)$/u.test(stage);
}

function isFollowUpRelationship(lead) {
  const status = String(lead?.status || "").toLowerCase();
  if (["lost", "archived"].includes(status)) return false;
  const tags = (lead?.tags || []).map((tag) => String(tag).toLowerCase());
  const hasOutreachMotion = tags.some((tag) => tag.startsWith("outreach:submitted") || tag === "outreach:replied");
  if (status === "follow-up" || hasOutreachMotion) return true;
  if (!lead?.due) return false;
  const untouchedResearchProspect = String(lead?.crmStage || "").toLowerCase() === "prospect research"
    && !lead?.lastTouch
    && !hasOutreachMotion;
  return !untouchedResearchProspect;
}

function crmEmailPermissionReady(lead, settings) {
  if (!lead?.email) return false;
  const tags = (lead.tags || []).map((tag) => String(tag).toLowerCase());
  if (tags.some((tag) => ["consent:denied", "do-not-contact", "unsubscribed", "email:guessed"].includes(tag))) return false;
  const permissionMode = settings?.brain?.autopilot?.permissionMode === "public-business" ? "public-business" : "opt-in-only";
  return permissionMode === "public-business" ? tags.includes("email:published-business") : leadConsentStatus(lead) === "opt-in";
}

function crmContactCard(l) {
  const due = isFollowUpRelationship(l) && l.due && daysUntil(l.due) <= 0;
  const sourceLinked = Boolean(crmSourceRecordUrl(l));
  return `<article class="crm-card ${due ? "is-due" : ""} ${leadsUi.selectedId === l.id ? "is-selected" : ""}" data-act="select" data-id="${esc(l.id)}">
    ${canEditRelationships() ? `<button class="record-x" data-act="remove" data-id="${esc(l.id)}" aria-label="Remove contact">×</button>` : ""}
    <div class="crm-avatar">${crmAvatar(l)}</div>
    <div class="crm-main">
      <div class="crm-row-title">${wsTag(l.ws)}<h4>${esc(l.name || l.company)}</h4><span class="crm-row-stage">${esc(statusLabel(l.status || "new"))}</span></div>
      <p>${esc(crmLaneLabel(l))} · ${l.email ? "published email" : l.website ? "website found" : "channel needed"} · ${sourceLinked ? "source linked" : "account record"}</p>
    </div>
    <div class="crm-row-score"><b>${l.fitScore ? `${esc(l.fitScore)}%` : "—"}</b><span>fit</span></div>
    <div class="crm-row-value"><b>${fmtMoney(Number(l.value || 0))}</b><span>${esc(dueLabel(l))}</span></div>
  </article>`;
}

function renderLeads(el, rerender) {
  const scope = crmUiScope();
  const ws = leadWorkspaceId();
  const chicagoShots = ws === "client-chicagoshots";
  syncCrmSelectionScope(ws);
  syncServerCrm(ws, rerender);
  const settings = workspaceCrmSettings(ws);
  const leads = filteredCrmContacts();
  const selected = leads.find((lead) => lead.id === leadsUi.selectedId) || leads[0] || null;
  const selectedSourceUrl = crmSourceRecordUrl(selected);
  const selectedWebsiteEvidenceUrl = crmOfficialWebsiteSourceUrl(selected);
  const selectedEvidence = crmEvidenceSignals(selected);
  const lanes = [["new", "New"], ["follow-up", "Follow-up"], ["proposal", "Proposal out"], ["lost", "Lost / archived"]];
  const pageSize = 40;
  const pageCount = Math.max(1, Math.ceil(leads.length / pageSize));
  leadsUi.page = Math.max(1, Math.min(pageCount, leadsUi.page || 1));
  const pageStart = (leadsUi.page - 1) * pageSize;
  const pageLeads = leads.slice(pageStart, pageStart + pageSize);
  const segments = [
    ["all", "All targets"],
    ["events-hospitality", "Events"],
    ["healthcare", "Healthcare"],
    ["sports-fitness", "Sports"],
    ["education", "Education"],
    ["wedding-ecosystem", "Weddings"],
    ["coaches-programs", "Coaches"],
    ["creative-partners", "Partners"],
  ];
  const studioSourceVisible = ws === 'client-chicagoshots' && isDatabaseSession() && ['owner','admin'].includes(session.get?.()?.orgRole);
  const retainedStudioSource = studioSourceVisible && studioContactsController?.active() ? studioContactsRoot : null;
  retainedStudioSource?.remove();
  el.innerHTML = `
    ${studioSourceVisible ? '<div data-studio-contacts-mount></div>' : ''}
    <section class="crm-discovery">
      <div class="crm-discovery-mark" aria-hidden="true">✦</div>
      <form class="lead-intel-form" data-lead-form>
        <label><span>Prospect finder</span><input data-lead-prompt value="${esc(leadsUi.prompt)}" placeholder="Describe the organizations you want to add…" ${leadsUi.researching ? "disabled" : ""} /></label>
        <button class="btn btn-primary" type="submit" ${leadsUi.researching ? "disabled" : ""}>${leadsUi.researching ? "Researching…" : "Build list"}</button>
      </form>
      <p><b>${Number(settings.dailyPullTarget || 0).toLocaleString()}/day</b><span>research target</span></p>
    </section>
    <div class="crm-segments" role="group" aria-label="Prospect market">
      ${segments.map(([id, label]) => `<button type="button" data-crm-segment="${esc(id)}" class="${leadsUi.segment === id ? "is-active" : ""}">${esc(label)}<b>${id === "all" ? leads.length : store.state.leads.filter((lead) => lead.ws === ws && !isActiveClient(lead) && (lead.tags || []).some((tag) => String(tag).toLowerCase() === `lane:${id}`)).length}</b></button>`).join("")}
    </div>
    <div class="crm-toolbar">
      <input class="crm-search" data-crm-search value="${esc(leadsUi.query)}" placeholder="Search clients, socials, emails, tags..." />
      <select class="crm-filter" data-crm-status>${[["all", "All"], ...lanes].map(([id, label]) => `<option value="${esc(id)}" ${leadsUi.status === id ? "selected" : ""}>${esc(label)}</option>`).join("")}</select>
      <span class="crm-result-count">${leads.length.toLocaleString()} result${leads.length === 1 ? "" : "s"}</span>
    </div>
    <div class="crm-layout">
      <div class="crm-list-wrap">
        <div class="crm-list-head"><span>Organization</span><span>Fit</span><span>Value / due</span></div>
        <div class="crm-list">${pageLeads.map(crmContactCard).join("") || productStateHtml("empty", {
        title: "No native CRM contacts yet",
        detail: studioSourceVisible ? "Use Prospect finder or add a relationship manually. Studio source contacts remain in their separate read-only library above." : "Use Prospect finder to source public organizations or add a relationship manually.",
        actionLabel: "New contact",
        actionAttribute: "data-act=add",
      })}</div>
        ${leads.length ? `<footer class="crm-pager"><span>${(pageStart + 1).toLocaleString()}–${Math.min(pageStart + pageSize, leads.length).toLocaleString()} of ${leads.length.toLocaleString()}</span><div><button class="btn btn-quiet" type="button" data-crm-page="prev" ${leadsUi.page <= 1 ? "disabled" : ""}>← Previous</button><b>${leadsUi.page} / ${pageCount}</b><button class="btn btn-quiet" type="button" data-crm-page="next" ${leadsUi.page >= pageCount ? "disabled" : ""}>Next →</button></div></footer>` : ""}
      </div>
      <aside class="crm-detail">
        ${selected ? `
          <div class="crm-detail-head"><div class="crm-avatar is-large">${crmAvatar(selected)}</div><div><p>${esc(selected.crmStage || statusLabel(selected.status))}</p><h3>${esc(selected.name || selected.company)}</h3><span>${esc(selected.company || "")}</span></div></div>
          <div class="crm-detail-flags"><span>${esc(crmLaneLabel(selected))}</span><span>${selected.email ? "Published email" : "Email research needed"}</span><span>Permission ${esc(leadConsentStatus(selected))}</span></div>
          <div class="crm-detail-grid">
            <span><b>Email</b><i>${esc(selected.email || "—")}</i></span>
            <span><b>Phone</b><i>${esc(selected.phone || "—")}</i></span>
            <span><b>Website</b><i>${selected.website ? `<a href="${esc(socialUrl("website", selected.website))}" target="_blank" rel="noopener noreferrer">${esc(selected.website)}</a>` : "—"}</i></span>
            <span><b>Value</b><i>${fmtMoney(Number(selected.value || 0))}</i></span>
          </div>
          <section class="crm-source-proof" aria-label="Research proof">
            <div><p>Research proof</p><strong>${esc(selected.source || "Account record")}</strong></div>
            <span>${selectedEvidence.length ? `${selectedEvidence.length} public signal${selectedEvidence.length === 1 ? "" : "s"}: ${esc(selectedEvidence.join(" · "))}` : "No public contact signals saved"} · added ${selected.createdAt ? esc(fmtDate(selected.createdAt, { year: "numeric" })) : "date unavailable"}</span>
            <div>${selectedSourceUrl ? `<a href="${esc(selectedSourceUrl)}" target="_blank" rel="noopener noreferrer">Open directory record ↗</a>` : `<i>Directory source not attached</i>`}${selectedWebsiteEvidenceUrl ? ` · <a href="${esc(selectedWebsiteEvidenceUrl)}" target="_blank" rel="noopener noreferrer">Open official-site evidence ↗</a>` : ""}</div>
          </section>
          ${crmContactEmailTrail(selected)}
          <div class="crm-socials is-detail">${leadSocialLinks(selected) || "<span>No social handles saved yet.</span>"}</div>
          <p class="record-next">▸ ${esc(selected.next || "No next step set")}</p>
          <p class="record-notes">${esc(selected.notes || "No notes yet.")}</p>
          ${(selected.qualification && selected.qualification.length) ? `<ul class="lead-checks">${selected.qualification.slice(0, 5).map((item) => `<li>${esc(item)}</li>`).join("")}</ul>` : ""}
          <div class="record-actions">
            ${canEditRelationships() ? `<button class="btn" data-act="edit" data-id="${esc(selected.id)}">Edit CRM fields</button>` : ""}
            ${selected.outreach ? `<button class="btn" data-act="copy-outreach" data-id="${esc(selected.id)}">Copy outreach angle</button>` : ""}
            ${selected.status === "new" ? `<button class="btn" data-act="advance" data-id="${esc(selected.id)}">Start follow-up</button>` : ""}
            ${["new", "follow-up"].includes(selected.status) ? (chicagoShots
              ? `<button class="btn" data-act="copy-chicagoshots-pitch" data-id="${esc(selected.id)}">Copy pitch draft</button>`
              : `<button class="btn" data-act="propose" data-id="${esc(selected.id)}">Convert to proposal</button>`) : ""}
            ${selected.status === "proposal" ? `<button class="btn btn-good" data-act="won" data-id="${esc(selected.id)}">Mark won</button><button class="btn btn-quiet" data-act="lost" data-id="${esc(selected.id)}">Mark lost</button>` : ""}
            ${selected.status === "won" ? `<button class="btn" data-act="review" data-id="${esc(selected.id)}">Prepare review request</button>` : ""}
            ${selected.status === "lost" ? `<button class="btn btn-quiet" data-act="revive" data-id="${esc(selected.id)}">Re-open</button>` : ""}
          </div>
        ` : productStateHtml("empty", { title: "No contact selected", detail: "Choose a contact to open its organization-scoped CRM profile." })}
      </aside>
    </div>`;
  const studioSourceSlot = el.querySelector('[data-studio-contacts-mount]');
  if (studioSourceSlot) {
    if (retainedStudioSource) studioSourceSlot.replaceWith(retainedStudioSource);
    else { studioContactsController?.destroy(); studioContactsRoot = studioSourceSlot; studioContactsController = renderStudioContacts(studioSourceSlot, { getTenant: () => leadWorkspaceId(), getToken: () => session.token?.() || '', getSessionId: () => session.get?.()?.sessionId || '', getIdentity: () => JSON.stringify(session.get?.() || {}), isActive: () => crmUiCurrent(scope) && el.isConnected, onDenied: () => { if (crmUiCurrent(scope)) { crmUiEpoch++; leadsUi.loadedOrg = ''; (el.closest('[data-crm-account]') || el).replaceChildren(); } } }); }
  } else { studioContactsController?.destroy(); studioContactsController = null; studioContactsRoot = null; }
  const find = (id) => store.state.leads.find((l) => l.ws === scope.ws && l.id === id);
  el.querySelector("[data-crm-search]")?.addEventListener("input", (event) => { leadsUi.query = event.currentTarget.value; leadsUi.page = 1; rerender(); });
  el.querySelector("[data-crm-status]")?.addEventListener("change", (event) => { leadsUi.status = event.currentTarget.value; leadsUi.page = 1; rerender(); });
  el.querySelectorAll("[data-crm-segment]").forEach((button) => button.addEventListener("click", () => { leadsUi.segment = button.dataset.crmSegment || "all"; leadsUi.page = 1; rerender(); }));
  el.querySelectorAll("[data-crm-page]").forEach((button) => button.addEventListener("click", () => {
    leadsUi.page = Math.max(1, Math.min(pageCount, leadsUi.page + (button.dataset.crmPage === "next" ? 1 : -1)));
    rerender();
  }));
  const form = el.querySelector("[data-lead-form]");
  if (form) {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!crmUiCurrent(scope) || !canEditRelationships() || leadsUi.researching || crmFailures.get(`${scope.ws}:research`)?.uncertain) return;
      const input = form.querySelector("[data-lead-prompt]");
      const prompt = input?.value?.trim() || "";
      leadsUi.prompt = prompt;
      if (!prompt) {
        leadsUi.notice = "Tell Phantom who to target first: schools, gyms, creators, service companies, warm prospects, or any niche.";
        rerender();
        return;
      }
      const pull = crmPullIntent(prompt);
      if (pull && scope.database) {
        if (/\b(per|a|each)\s+day\b|\bdaily\b/i.test(prompt)) {
          const savedCommand = await applyCrmCommand(prompt, scope, rerender);
          if (!savedCommand || !crmUiCurrent(scope) || crmFailures.has(`${scope.ws}:settings`)) return;
        }
        leadsUi.researching = true;
        leadsUi.notice = `Pulling ${pull.count.toLocaleString()} CRM candidate${pull.count === 1 ? "" : "s"} into ${leadWorkspaceName()}...`;
        rerender();
        try {
          const result = await pullOrgCrmContacts(pull, { scope: scope.native });
          assertCrmUiScope(scope);
          if (result?.ok) {
            const ws = scope.ws;
            const other = store.state.leads.filter((lead) => lead.ws !== ws);
            const merged = [...(result.contacts || []), ...store.state.leads.filter((lead) => lead.ws === ws && !result.contacts?.some((c) => c.id === lead.id))];
            store.state.leads = [...merged, ...other];
            store.state.crmSettings[ws] = result.settings || workspaceCrmSettings(ws);
            setCrmSelection(result.contacts?.[0]?.id || leadsUi.selectedId);
            const created = Number(result.created || 0);
            const skipped = Number(result.skippedExisting || 0);
            const market = String(result.source?.market || "the selected market");
            const createdCopy = created
              ? `Added ${created.toLocaleString()} sourced public organization${created === 1 ? "" : "s"} from ${market}.`
              : `No new organizations were added from ${market}.`;
            const skippedCopy = skipped ? ` ${skipped.toLocaleString()} existing record${skipped === 1 ? " was" : "s were"} skipped.` : "";
            const limitCopy = result.truncated ? " The request was capped at 100 records for this run; run it again to continue." : "";
            const enrichment = result.source?.websiteEnrichment || {};
            const enrichmentCopy = Number(enrichment.attempted || 0)
              ? ` Verified ${Number(enrichment.verified || 0).toLocaleString()} official website${Number(enrichment.verified || 0) === 1 ? "" : "s"} and added ${Number(enrichment.publishedEmailsAdded || 0).toLocaleString()} published email${Number(enrichment.publishedEmailsAdded || 0) === 1 ? "" : "s"}.`
              : "";
            leadsUi.notice = `${createdCopy}${skippedCopy}${enrichmentCopy}${limitCopy} Source proof is attached; permission remains unknown until reviewed.`;
            pushActivity("Easy CRM", `pulled ${Number(result.created || 0).toLocaleString()} CRM candidate${result.created === 1 ? "" : "s"} for ${leadWorkspaceName()}.`, ws);
            store.save();
          } else {
            leadsUi.notice = result?.uncertain ? 'Attention: research was not confirmed. Reload saved contacts and check them before pulling again.' : String(result?.error || "Public research is not connected. No placeholder contacts were added.");
            if (result?.uncertain) crmFailures.set(`${scope.ws}:research`, { scope, message: leadsUi.notice, uncertain: true, retryable: false });
          }
        } catch (error) {
          if (crmUiCurrent(scope)) leadsUi.notice = `CRM pull was not confirmed: ${error instanceof Error ? error.message : "unknown error"}. Reload saved contacts before pulling again.`;
        } finally {
          if (crmUiCurrent(scope)) { leadsUi.researching = false; rerender(); }
        }
        return;
      }
      const commandNotice = await applyCrmCommand(prompt, scope, rerender);
      if (!crmUiCurrent(scope) || crmFailures.has(`${scope.ws}:settings`)) return;
      leadsUi.notice = commandNotice || "Public research requires a signed-in organization and a connected provider. No placeholder or invented contacts were added. You can still capture a real contact manually.";
      store.save();
      rerender();
    });
  }
  bindCrmActions(el, {
    select: (id) => { setCrmSelection(id); rerender(); },
    add: () => {
      if (!canEditRelationships()) return;
      relationshipsUi.editingId = "";
      relationshipsUi.editorValues = null;
      relationshipsUi.editorOpen = true;
      relationshipsUi.settingsOpen = false;
      rerender();
    },
    edit: (id) => {
      if (!canEditRelationships() || !find(id)) return;
      relationshipsUi.editingId = id;
      relationshipsUi.editorValues = null;
      relationshipsUi.editorOpen = true;
      relationshipsUi.settingsOpen = false;
      rerender();
    },
    remove: async (id) => {
      const l = find(id);
      if (!l || !canEditRelationships() || !window.confirm(`Remove ${l.name || l.company} from this organization's CRM?`)) return;
      return runCrmMutation({ key: `${scope.ws}:contact:${id}`, contactId: id, scope, rerender,
        request: () => scope.database ? deleteOrgCrmContact(id, { scope: scope.native }) : { ok: true },
        commit: () => { store.state.leads = store.state.leads.filter(item => item.id !== id || item.ws !== scope.ws); if (leadsUi.selectedId === id) setCrmSelection(''); pushActivity('Relationships', `removed relationship: ${l.name || l.company}.`, scope.ws); leadsUi.notice = scope.database ? 'Contact removal saved.' : 'Contact removed locally in this browser.'; },
      });
    },
    "copy-outreach": (id, btn) => copyText(btn, leadDraftText(find(id))),
    "email-audit": () => { setRelationshipView("followups"); rerender(); },
    advance: id => patchCrmLead(find(id), { status: 'follow-up' }, { scope, rerender }),
    "copy-chicagoshots-pitch": (id, btn) => {
      const lead = find(id);
      if (chicagoShots && lead && ["new", "follow-up"].includes(lead.status)) return copyText(btn, chicagoShotsPitchText(lead));
    },
    propose: (id) => {
      const l = find(id);
      if (chicagoShots || !l) return;
      const pkg = PACKAGES.find((p) => p.price >= l.value) || PACKAGES[2];
      const p = { id: uid("prop"), ws: l.ws, client: l.company, contact: l.name, pkg: pkg.id, price: pkg.price, retainer: "keeper", status: "draft", pain: l.notes || "Capture the pain in one sentence.", scope: ["Build scoped to the outcome", "Lead capture + follow-up wiring", "Review engine", "30-day watch"], timeline: "2 weeks build, launch week 3", updated: new Date().toISOString() };
      return patchCrmLead(l, { status: 'proposal', nextStep: 'Proposal drafted — review it in Proposal Forge' }, { scope, rerender, category: 'Proposal Forge', activity: `opened a ${pkg.name} draft for ${l.company}. Nothing was sent.`, after: target => {
        store.state.proposals.unshift(p); target.proposalId = p.id;
        if (proposalServerAvailable()) createServerProposal({ ...p, leadId: l.id }).then(result => {
          if (!crmUiCurrent(scope) || !result?.proposal) return;
          Object.assign(p, result.proposal); target.proposalId = result.proposal.id; proposalUi.notice = 'Server proposal saved. Nothing was sent.'; store.save();
        }).catch(error => { if (crmUiCurrent(scope)) proposalUi.notice = error?.message || 'Server proposal save failed; the local draft remains available.'; });
      } });
    },
    won: id => patchCrmLead(find(id), { status: 'won', nextStep: 'Kick off delivery' }, { scope, rerender, category: 'Client CRM', activity: l => `marked ${l.company} as won.`, after: l => { const p = store.state.proposals.find(x => x.ws === scope.ws && x.id === l.proposalId); if (p) p.status = 'won'; } }),
    lost: id => patchCrmLead(find(id), { status: 'lost', nextStep: 'Re-engage in 90 days' }, { scope, rerender, after: l => { const p = store.state.proposals.find(x => x.ws === scope.ws && x.id === l.proposalId); if (p) p.status = 'lost'; } }),
    revive: id => patchCrmLead(find(id), { status: 'follow-up', nextStep: 'Warm re-engage with a proof point' }, { scope, rerender }),
    review: (id) => {
      const l = find(id);
      store.state.reviews.unshift({ id: uid("rev"), ws: l.ws, client: `${l.name} — ${l.company}`, status: "draft", channel: "Google", draft: `${l.name.split(" ")[0]} — glad this one landed. A short review helps the next owner find us; two sentences is plenty. Link below.`, link: "review-link-ready", received: null, quote: null });
      pushActivity("Offers to review", `drafted a review request for ${l.company}.`, l.ws);
      store.save(); rerender();
    },
  }, scope);
}

/* ============================ PROPOSAL FORGE ============================ */
function syncServerProposals(rerender) {
  const tenant = activeOrgId() || "";
  if (!proposalServerAvailable() || !tenant || proposalUi.loadedTenant === tenant || proposalUi.loadingTenant === tenant) return;
  proposalUi.loadingTenant = tenant;
  loadProposals().then((payload) => {
    if (!payload?.ok) return;
    const serverProposals = payload.document?.proposals || [];
    // Replace the complete server-backed slice for this tenant. Retaining a
    // missing server row resurrected deleted proposals from browser storage.
    const retainedLocal = store.state.proposals.filter((proposal) => proposal.ws !== tenant || !proposal.serverBacked);
    store.state.proposals = [...serverProposals, ...retainedLocal];
    proposalUi.loadedTenant = tenant;
    proposalUi.notice = "Server proposals saved. Drafts remain approval-only.";
    store.save();
    rerender();
  }).catch((error) => {
    proposalUi.notice = error?.message || "Server proposals are unavailable; local drafts remain visible.";
  }).finally(() => {
    if (proposalUi.loadingTenant === tenant) proposalUi.loadingTenant = "";
  });
}

function renderProposals(el, rerender) {
  syncServerProposals(rerender);
  const props = visible(store.state.proposals);
  const proposalText = (p) => {
    const pkg = PACKAGES.find((x) => x.id === p.pkg);
    const ret = RETAINERS.find((x) => x.id === p.retainer);
    return [
      `PROPOSAL — ${p.client}`, ``,
      `The problem: ${p.pain}`, ``,
      `The plan (${pkg?.name} — ${fmtMoney(p.price)}):`,
      ...p.scope.map((x) => `  • ${x}`), ``,
      `Timeline: ${p.timeline}`,
      ret ? `Ongoing: ${ret.name} retainer — ${ret.range || fmtMoney(ret.price) + "/mo"} (${ret.blurb})` : ``,
      ``, `Nothing goes live without your approval at each step.`, `— PhantomForce`,
    ].filter((x) => x !== undefined).join("\n");
  };
  el.innerHTML = `
    <div class="ws-toolbar">
      <p class="ws-note">${esc(proposalUi.notice || "Draft-only proposal workspace. Nothing sends without approval.")}<br />Offer ladder: ${PACKAGES.map((p) => `${p.name} ${fmtMoney(p.price)}`).join(" · ")} — retainers ${RETAINERS.map((r) => r.range || fmtMoney(r.price) + "/mo").join(" · ")}.</p>
      <button class="btn btn-primary" data-act="add">+ New proposal</button>
    </div>
    <div class="stack">
      ${props.map((p) => {
        const pkg = PACKAGES.find((x) => x.id === p.pkg);
        const ret = RETAINERS.find((x) => x.id === p.retainer);
        return `
        <article class="record record-wide">
          <button class="record-x" data-act="remove" data-id="${p.id}" aria-label="Remove proposal">×</button>
          <div class="record-top">
            ${wsTag(p.ws)}
            <h4>${esc(p.client)} ${chip(p.status)}</h4>
            <b class="record-price">${fmtMoney(p.price)}${ret ? ` <i>+ ${esc(ret.range || fmtMoney(ret.price) + "/mo")}</i>` : ""}</b>
          </div>
          <p class="record-sub">${esc(pkg?.name || "Custom")} · ${esc(p.timeline)} · updated ${ago(p.updated)}</p>
          <p class="record-notes"><b>Pain:</b> ${esc(p.pain)}</p>
          <ul class="record-list">${p.scope.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
          <div class="record-actions">
            <button class="btn" data-act="copy" data-id="${p.id}">Copy proposal</button>
            ${p.status === "draft" ? `<button class="btn btn-good" data-act="ready" data-id="${p.id}">Mark send-ready</button>` : ""}
            ${p.status === "sent-ready" ? `<button class="btn btn-good" data-act="won" data-id="${p.id}">Mark won</button><button class="btn btn-quiet" data-act="lost" data-id="${p.id}">Mark lost</button>` : ""}
            ${p.status === "won" ? `<button class="btn" data-act="invoice" data-id="${p.id}">Mark invoice-ready</button>` : ""}
            ${p.status === "invoice-ready" ? `<span class="hint-inline">Invoice-ready — payment connector not wired, tracked in Accounting.</span>` : ""}
          </div>
        </article>`;
      }).join("") || empty("No proposals yet. Convert a lead or ask Phantom AI to draft one.")}
    </div>`;
  const find = (id) => visible(store.state.proposals).find((p) => p.id === id);
  bindActions(el, {
    add: () => {
      const client = prompt("Client / business name:");
      if (!client) return;
      const p = { id: uid("prop"), ws: currentWs() === "phantomforce" ? "phantomforce" : currentWs(), client: client.trim(), contact: client.trim(), pkg: "core", price: 1500, retainer: "keeper", status: "draft", pain: "Capture the pain in one sentence.", scope: ["Build scoped to the outcome", "Lead capture + follow-up wiring", "Review engine", "30-day watch"], timeline: "2 weeks build, launch week 3", updated: new Date().toISOString() };
      store.state.proposals.unshift(p);
      pushActivity("Proposal Forge", `opened a Core draft for ${client.trim()}. Nothing was sent.`);
      if (proposalServerAvailable()) createServerProposal(p).then((result) => {
        if (!result?.proposal) return;
        Object.assign(p, result.proposal);
        proposalUi.notice = "Server proposal saved. Nothing was sent.";
        store.save(); rerender();
      }).catch((error) => { proposalUi.notice = error?.message || "Server proposal save failed; the local draft remains available."; rerender(); });
      store.save(); rerender();
    },
    copy: (id, btn) => copyText(btn, proposalText(find(id))),
    remove: (id) => {
      const p = find(id);
      store.state.proposals = store.state.proposals.filter((item) => item.id !== id || item.ws !== currentWs());
      visible(store.state.leads).forEach((lead) => { if (lead.proposalId === id) lead.proposalId = null; });
      if (p) pushActivity("Proposal Forge", `removed proposal: ${p.client}.`, p.ws);
      if (p?.serverBacked && proposalServerAvailable()) deleteServerProposal(id).catch((error) => { proposalUi.notice = error?.message || "Server proposal delete failed."; });
      store.save(); rerender();
    },
    ready: (id) => { const p = find(id); p.status = "sent-ready"; p.updated = new Date().toISOString(); pushActivity("Proposal Forge", `moved ${p.client} to send-ready. Nothing was sent.`, p.ws); if (p.serverBacked && proposalServerAvailable()) updateServerProposal(id, { status: p.status }).catch((error) => { proposalUi.notice = error?.message || "Server proposal update failed."; }); store.save(); rerender(); },
    won: (id) => { const p = find(id); p.status = "won"; pushActivity("Offers", `${p.client} proposal marked won — ${fmtMoney(p.price)}.`, p.ws); if (p.serverBacked && proposalServerAvailable()) updateServerProposal(id, { status: p.status }).catch((error) => { proposalUi.notice = error?.message || "Server proposal update failed."; }); store.save(); rerender(); },
    lost: (id) => { const p = find(id); p.status = "lost"; if (p.serverBacked && proposalServerAvailable()) updateServerProposal(id, { status: p.status }).catch((error) => { proposalUi.notice = error?.message || "Server proposal update failed."; }); store.save(); rerender(); },
    invoice: (id) => { const p = find(id); p.status = "invoice-ready"; pushActivity("Accounting Ledger", `${p.client} marked invoice-ready.`, p.ws); if (p.serverBacked && proposalServerAvailable()) updateServerProposal(id, { status: p.status }).catch((error) => { proposalUi.notice = error?.message || "Server proposal update failed."; }); store.save(); rerender(); },
  });
}

/* ============================ REVIEW DESK ============================ */
function renderReviews(el, rerender) {
  const reviews = visible(store.state.reviews);
  el.innerHTML = `
    <div class="ws-toolbar">
      <p class="ws-note">draft → approved to request → sent (manual) → received → publish approval → published-ready. No auto-publishing.</p>
      <button class="btn btn-primary" data-act="add">+ Review request</button>
    </div>
    <div class="stack">
      ${reviews.map((r) => `
        <article class="record record-wide">
          <button class="record-x" data-act="remove" data-id="${r.id}" aria-label="Remove review request">×</button>
          <div class="record-top">${wsTag(r.ws)}<h4>${esc(r.client)} ${chip(r.status)}</h4><b class="record-price">${esc(r.channel)}</b></div>
          ${r.draft ? `<p class="record-notes"><b>Request draft:</b> ${esc(r.draft)}</p>` : ""}
          ${r.quote ? `<blockquote class="quote-preview">“${esc(r.quote)}”<footer>— ${esc(r.client.split(" — ")[0])}</footer></blockquote>` : ""}
          <div class="record-actions">
            ${r.draft ? `<button class="btn" data-act="copy" data-id="${r.id}">Copy request</button>` : ""}
            ${r.status === "draft" ? `<button class="btn btn-good" data-act="approve-req" data-id="${r.id}">Approve to request</button>` : ""}
            ${r.status === "approved" ? `<button class="btn" data-act="sent" data-id="${r.id}">Mark sent (manual)</button>` : ""}
            ${r.status === "sent" ? `<button class="btn" data-act="received" data-id="${r.id}">Log received review</button>` : ""}
            ${(r.status === "received" || r.status === "publish-ready") && r.quote ? `<button class="btn btn-good" data-act="queue-publish" data-id="${r.id}">Queue publish approval</button>` : ""}
            ${r.status === "published-ready" ? `<span class="hint-inline">Approved — publish-ready for the site's reviews wall.</span>` : ""}
          </div>
        </article>`).join("") || empty("No reviews in the pipeline. Mark a lead won, or draft a request.")}
    </div>`;
  const find = (id) => visible(store.state.reviews).find((r) => r.id === id);
  bindActions(el, {
    add: () => {
      const client = prompt("Who are we asking for a review?");
      if (!client) return;
      store.state.reviews.unshift({ id: uid("rev"), ws: currentWs() === "phantomforce" ? "phantomforce" : currentWs(), client: client.trim(), status: "draft", channel: "Google", draft: `${client.trim().split(" ")[0]} — if the work moved the needle, a short review helps the next owner find us. Two sentences is plenty — link below.`, link: "review-link-ready", received: null, quote: null });
      pushActivity("Offers to review", `drafted a review request for ${client.trim()}.`);
      store.save(); rerender();
    },
    copy: (id, btn) => { const r = find(id); copyText(btn, `${r.draft}\n\n${r.link || ""}`); },
    remove: (id) => {
      const r = find(id);
      store.state.reviews = store.state.reviews.filter((item) => item.id !== id || item.ws !== currentWs());
      if (r) pushActivity("Offers to review", `removed review request: ${r.client}.`, r.ws);
      store.save(); rerender();
    },
    "approve-req": (id) => { const r = find(id); r.status = "approved"; store.save(); rerender(); },
    sent: (id) => { const r = find(id); r.status = "sent"; pushActivity("Offers to review", `review request for ${r.client} marked sent (manual).`, r.ws); store.save(); rerender(); },
    received: (id) => {
      const r = find(id);
      const quote = prompt("Paste the review text they left:");
      if (!quote) return;
      r.status = "received"; r.quote = quote.trim(); r.received = new Date().toISOString();
      pushActivity("Offers to review", `logged a received review from ${r.client}.`, r.ws);
      store.save(); rerender();
    },
    "queue-publish": (id) => {
      const r = find(id);
      queueWorkspaceApproval({ id: uid("app"), ws: r.ws, type: "publish-review", title: `Publish ${r.client} testimonial to site`, detail: "Publishing adds this quote to the site's reviews wall.", ref: r.id, status: "pending", requestedBy: "Offers to review", at: new Date().toISOString() });
      pushActivity("Offers to review", `queued publish approval for ${r.client}'s testimonial.`, r.ws);
      store.save(); rerender();
    },
  });
}

/* ============================= BOOKINGS ============================= */
function renderBookings(el, rerender) {
  const bookings = visible(store.state.bookings).slice().sort((a, b) => new Date(a.when) - new Date(b.when));
  el.innerHTML = `
    <div class="ws-toolbar">
      <p class="ws-note">Appointment drafts are prepared here. Nothing lands on a real calendar until approved — and calendar wiring stays off until you connect it.</p>
      <button class="btn btn-primary" data-act="add">+ Appointment draft</button>
    </div>
    <div class="stack">
      ${bookings.map((b) => `
        <article class="record record-wide">
          <button class="record-x" data-act="remove" data-id="${b.id}" aria-label="Remove booking draft">×</button>
          <div class="record-top">${wsTag(b.ws)}<h4>${esc(b.type)} — ${esc(b.client)} ${chip(b.status)}</h4><b class="record-price">${fmtDateTime(b.when)}</b></div>
          <p class="record-sub">${b.duration} min · ${esc(b.location)}</p>
          <p class="record-notes"><b>Booking copy:</b> ${esc(b.copy)}</p>
          <div class="record-actions">
            <button class="btn" data-act="copy" data-id="${b.id}">Copy booking copy</button>
            ${b.status === "draft" ? `<button class="btn btn-good" data-act="queue" data-id="${b.id}">Queue for approval</button>` : ""}
            ${b.status === "approved" ? `<button class="btn" data-act="confirm" data-id="${b.id}">Mark confirmed (manual)</button>` : ""}
            ${b.status === "confirmed" ? `<span class="hint-inline">Confirmed manually — calendar-ready when a connector exists.</span>` : ""}
          </div>
        </article>`).join("") || empty("No appointments in the pipe. Draft one, or ask Phantom AI to book a call.")}
    </div>`;
  const find = (id) => visible(store.state.bookings).find((b) => b.id === id);
  bindActions(el, {
    add: () => {
      const client = prompt("Who is the appointment with?");
      if (!client) return;
      store.state.bookings.unshift({ id: uid("bk"), ws: currentWs() === "phantomforce" ? "phantomforce" : currentWs(), client: client.trim(), type: "Discovery call", when: new Date(Date.now() + 2 * 86400000).toISOString(), duration: 30, status: "draft", copy: `${client.trim().split(" ")[0]} — grabbing 30 minutes to walk through next steps. What works this week?`, location: "Phone" });
      pushActivity("Booking Coordinator", `drafted an appointment with ${client.trim()}.`);
      store.save(); rerender();
    },
    copy: (id, btn) => copyText(btn, find(id).copy),
    remove: (id) => {
      const b = find(id);
      store.state.bookings = store.state.bookings.filter((item) => item.id !== id || item.ws !== currentWs());
      if (b) pushActivity("Booking Coordinator", `removed booking draft: ${b.client}.`, b.ws);
      store.save(); rerender();
    },
    queue: (id) => {
      const b = find(id);
      queueWorkspaceApproval({ id: uid("app"), ws: b.ws, type: "booking", title: `Approve booking: ${b.type} with ${b.client}`, detail: `${fmtDateTime(b.when)} · ${b.duration} min · ${b.location}`, ref: b.id, status: "pending", requestedBy: "Booking Coordinator", at: new Date().toISOString() });
      pushActivity("Booking Coordinator", `queued booking approval for ${b.client}.`, b.ws);
      store.save(); rerender();
    },
    confirm: (id) => { const b = find(id); b.status = "confirmed"; pushActivity("Booking Coordinator", `confirmed ${b.type.toLowerCase()} with ${b.client}.`, b.ws); store.save(); rerender(); },
  });
}

/* ======================= OPERATOR WORKFLOWS ======================= */
function leadDueTime(lead) {
  const value = new Date(lead?.due || 0).getTime();
  return Number.isFinite(value) ? value : Number.MAX_SAFE_INTEGER;
}

function dueLabel(lead) {
  if (!lead?.due) return "No due date";
  const days = daysUntil(lead.due);
  if (days < 0) return `${Math.abs(days)}d overdue`;
  if (days === 0) return "Due today";
  if (days === 1) return "Due tomorrow";
  return `Due in ${days}d`;
}

function followUpLeads() {
  const ws = leadWorkspaceId();
  const query = operatorUi.followQuery.trim().toLowerCase();
  let records = store.state.leads
    .filter((lead) => lead.ws === ws && isFollowUpRelationship(lead))
    .sort((left, right) => leadDueTime(left) - leadDueTime(right));
  if (operatorUi.followFilter === "overdue") records = records.filter((lead) => lead.due && daysUntil(lead.due) < 0);
  if (operatorUi.followFilter === "today") records = records.filter((lead) => lead.due && daysUntil(lead.due) === 0);
  if (operatorUi.followFilter === "permission") records = records.filter((lead) => leadConsentStatus(lead) === "unknown");
  if (query) records = records.filter((lead) => `${lead.name || ""} ${lead.company || ""} ${lead.next || ""} ${lead.email || ""} ${lead.phone || ""}`.toLowerCase().includes(query));
  return records;
}

function communicationTarget(lead, channel, draft = null) {
  if (channel === "email") return lead?.email || draft?.to?.[0] || "";
  if (channel === "sms") return lead?.phone || "";
  return lead?.socials?.instagram || lead?.socials?.linkedin || lead?.socials?.x || "";
}

function crmContactEmailActivity(lead) {
  if (!lead) return [];
  const email = String(lead.email || "").trim().toLowerCase();
  return store.state.communications
    .filter((item) => item.ws === lead.ws && item.channel === "email")
    .filter((item) => item.leadId === lead.id || (!item.leadId && email && (item.to || []).some((target) => String(target).trim().toLowerCase() === email)))
    .slice()
    .sort((left, right) => new Date(right.providerReceipt?.lastEventAt || right.updatedAt || right.createdAt) - new Date(left.providerReceipt?.lastEventAt || left.updatedAt || left.createdAt));
}

function crmEmailActivityStatus(item) {
  return ({
    draft: "Private draft",
    pending: "Waiting approval",
    awaiting_approval: "Waiting approval",
    approved: "Send ready",
    claimed: "Sending",
    executing: "Sending",
    submitted: "Provider accepted",
    delivered: "Delivered",
    replied: "Reply received",
    bounced: "Bounced",
    failed: "Failed",
    blocked: "Blocked",
  })[String(item?.status || "").toLowerCase()] || statusLabel(item?.status || "Recorded");
}

function crmContactEmailTrail(lead) {
  const activity = crmContactEmailActivity(lead);
  const latest = activity[0];
  return `<details class="crm-comms-workbench" open data-relationship-email-audit>
    <summary><div><p>SERVER EMAIL HISTORY</p><h3>Email activity</h3></div><span>${latest ? esc(crmEmailActivityStatus(latest)) : "No activity yet"}</span></summary>
    ${activity.length ? `<div class="ops-timeline">${activity.slice(0, 5).map((item) => {
      const receipt = item.providerReceipt || null;
      const latestReply = receipt?.events?.filter((event) => event.eventType === "replied" && event.replyPreview).slice(-1)[0] || null;
      const proof = receipt
        ? `${receipt.provider || "Email provider"} receipt · ${Number(receipt.replyCount || 0)} repl${Number(receipt.replyCount || 0) === 1 ? "y" : "ies"}`
        : item.serverBacked ? "Server work record · no provider delivery receipt yet" : "Private browser draft · nothing sent";
      return `<article><span>${esc(crmEmailActivityStatus(item))}</span><b>${esc(item.subject || "CRM email")}</b><p>${esc(latestReply?.replyPreview || proof)}</p><i>${esc(fmtDateTime(receipt?.lastEventAt || item.updatedAt || item.createdAt))}</i></article>`;
    }).join("")}</div>` : `<p class="ws-note">No email has been drafted, approved, submitted, delivered, or replied to for this relationship.</p>`}
    <div class="record-actions"><button class="btn btn-quiet" type="button" data-act="email-audit">Open full email queue</button></div>
  </details>`;
}

function renderFollowUp(el, rerender) {
  const scope = crmUiScope();
  const ws = leadWorkspaceId();
  const all = store.state.leads.filter((lead) => lead.ws === ws && isFollowUpRelationship(lead));
  const records = followUpLeads();
  const overdue = all.filter((lead) => lead.due && daysUntil(lead.due) < 0).length;
  const today = all.filter((lead) => lead.due && daysUntil(lead.due) === 0).length;
  const unknown = all.filter((lead) => leadConsentStatus(lead) === "unknown").length;
  const pageSize = 35;
  const pageCount = Math.max(1, Math.ceil(records.length / pageSize));
  operatorUi.followPage = Math.max(1, Math.min(pageCount, operatorUi.followPage || 1));
  const pageStart = (operatorUi.followPage - 1) * pageSize;
  const pageRecords = records.slice(pageStart, pageStart + pageSize);
  el.innerHTML = `
    <section class="ops-summary" aria-label="Follow-up status">
      <article><span>Due now</span><b>${(overdue + today).toLocaleString()}</b><i>${overdue} overdue · ${today} today</i></article>
      <article><span>Open follow-ups</span><b>${all.length.toLocaleString()}</b><i>sorted by deadline</i></article>
      <article><span>Permission unknown</span><b>${unknown.toLocaleString()}</b><i>drafting allowed · sending blocked</i></article>
    </section>
    <div class="ws-toolbar ops-toolbar">
      <p class="ws-note">Prepare the next touch here. Drafts are safe; outreach can only enter Approvals after a real destination and permission are recorded.</p>
      <input class="crm-search" data-follow-query value="${esc(operatorUi.followQuery)}" placeholder="Search follow-ups..." />
      <select class="crm-filter" data-follow-filter>
        ${[["action", "All open"], ["overdue", "Overdue"], ["today", "Due today"], ["permission", "Permission unknown"]].map(([value, label]) => `<option value="${value}" ${operatorUi.followFilter === value ? "selected" : ""}>${label}</option>`).join("")}
      </select>
    </div>
    ${operatorUi.notice ? `<div class="ops-notice">${esc(operatorUi.notice)}</div>` : ""}
    <details class="crm-comms-workbench">
      <summary><div><p>AUTOMATION AUDIT TRAIL</p><h3>Show email activity details</h3></div><span>Draft → policy → provider receipt → reply</span></summary>
      <div data-crm-comms></div>
    </details>
    <div class="stack ops-stack">
      ${pageRecords.map((lead) => {
        const consent = leadConsentStatus(lead);
        const destination = lead.email || lead.phone || lead.socials?.instagram || "";
        return `<article class="record record-wide ops-record ${lead.due && daysUntil(lead.due) < 0 ? "is-critical" : ""}">
          <div class="record-top">${wsTag(lead.ws)}<h4>${esc(lead.name || lead.company)}</h4><b class="ops-due">${esc(dueLabel(lead))}</b></div>
          <p class="record-sub">${esc(lead.company || "Independent contact")} · last touch ${lead.lastTouch ? ago(lead.lastTouch) : "not recorded"} · permission ${esc(consent)}</p>
          <p class="record-notes"><b>Next:</b> ${esc(lead.next || "Set the next step before outreach.")}</p>
          <p class="record-sub">${destination ? `Destination on file: ${esc(destination)}` : "No email, phone, or social destination on file."}</p>
          <div class="record-actions">
            <button class="btn btn-primary" data-act="draft-followup" data-id="${esc(lead.id)}" ${canEditRelationships() ? "" : "disabled"}>Prepare draft</button>
            <button class="btn" data-act="done-followup" data-id="${esc(lead.id)}" ${canEditRelationships() ? "" : "disabled"}>Touch completed</button>
            <button class="btn btn-quiet" data-act="snooze-followup" data-id="${esc(lead.id)}" ${canEditRelationships() ? "" : "disabled"}>Snooze 3 days</button>
            <select class="ops-consent" data-follow-consent="${esc(lead.id)}" aria-label="Outreach permission for ${esc(lead.name || lead.company)}" ${canEditRelationships() ? "" : "disabled"}>
              ${[["unknown", "Permission unknown"], ["opt-in", "Permission confirmed"], ["opt-out", "Do not contact"]].map(([value, label]) => `<option value="${value}" ${consent === value ? "selected" : ""}>${label}</option>`).join("")}
            </select>
          </div>
        </article>`;
      }).join("") || productStateHtml("empty", { title: "No follow-ups in this view", detail: "Change the filter or add a lead with a next step and due date." })}
    </div>
    ${records.length ? `<footer class="crm-pager"><span>${(pageStart + 1).toLocaleString()}–${Math.min(pageStart + pageSize, records.length).toLocaleString()} of ${records.length.toLocaleString()}</span><div><button class="btn btn-quiet" type="button" data-follow-page="prev" ${operatorUi.followPage <= 1 ? "disabled" : ""}>← Previous</button><b>${operatorUi.followPage} / ${pageCount}</b><button class="btn btn-quiet" type="button" data-follow-page="next" ${operatorUi.followPage >= pageCount ? "disabled" : ""}>Next →</button></div></footer>` : ""}`;
  const find = id => store.state.leads.find(lead => lead.ws === scope.ws && lead.id === id);
  el.querySelector("[data-follow-query]")?.addEventListener("input", (event) => { operatorUi.followQuery = event.currentTarget.value; operatorUi.followPage = 1; rerender(); });
  el.querySelector("[data-follow-filter]")?.addEventListener("change", (event) => { operatorUi.followFilter = event.currentTarget.value; operatorUi.followPage = 1; rerender(); });
  el.querySelectorAll("[data-follow-page]").forEach((button) => button.addEventListener("click", () => {
    operatorUi.followPage = Math.max(1, Math.min(pageCount, operatorUi.followPage + (button.dataset.followPage === "next" ? 1 : -1)));
    rerender();
  }));
  el.querySelectorAll("[data-follow-consent]").forEach((select) => {
    select.onchange = () => {
      if (!crmUiCurrent(scope) || !canEditRelationships()) return;
      const lead = find(select.dataset.followConsent);
      if (!lead) return;
      const value = select.value, tags = [...(lead.tags || []).filter(item => !/^consent:/i.test(String(item))), `consent:${value}`];
      void patchCrmLead(lead, { tags }, { scope, rerender, category: 'Follow-up Desk', activity: `set outreach permission for ${lead.name || lead.company} to ${value}.` });
    };
  });
  const commsMount = el.querySelector("[data-crm-comms]");
  if (commsMount) renderComms(commsMount, rerender);
  bindCrmActions(el, {
    "draft-followup": (id) => {
      if (!canEditRelationships()) return;
      const lead = find(id); if (!lead) return;
      const existing = visible(store.state.communications).find((item) => item.leadId === id && item.status === "draft");
      const channel = lead.email ? "email" : lead.phone ? "sms" : "social";
      const draft = existing || { id: uid("comm"), ws: lead.ws, leadId: lead.id, channel, status: "draft", createdAt: new Date().toISOString() };
      draft.body = lead.outreach || `${String(lead.name || "there").split(" ")[0]} - following up on ${lead.next || "our last conversation"}. What is the best next step from your side?`;
      draft.updatedAt = new Date().toISOString();
      if (!existing) store.state.communications.unshift(draft);
      operatorUi.notice = `Draft prepared for ${lead.name || lead.company}. Nothing was sent.`;
      pushActivity("Follow-up Desk", `prepared a ${channel} draft for ${lead.name || lead.company}. Nothing was sent.`, lead.ws);
      store.save(); rerender();
    },
    "done-followup": (id) => {
      const lead = find(id); if (!lead) return;
      return patchCrmLead(lead, { lastTouchAt: new Date().toISOString(), dueAt: new Date(Date.now() + 7 * 86400000).toISOString(), status: ['won', 'proposal'].includes(lead.status) ? lead.status : 'follow-up', nextStep: 'Check response and choose the next safe step' }, { scope, rerender, category: 'Follow-up Desk', activity: `recorded a completed touch for ${lead.name || lead.company}.` });
    },
    "snooze-followup": (id) => {
      const lead = find(id); if (!lead) return;
      return patchCrmLead(lead, { dueAt: new Date(Date.now() + 3 * 86400000).toISOString() }, { scope, rerender, category: 'Follow-up Desk', activity: `snoozed ${lead.name || lead.company} for three days.` });
    },
  }, scope);
}

function syncServerCommunicationActions(ws, rerender) {
  if (!isDatabaseSession()) return;
  if (communicationServerSync.scope !== ws) Object.assign(communicationServerSync, { scope: ws, state: "idle", lastAt: 0, error: "" });
  const now = Date.now();
  if (communicationServerSync.state === "loading" || now - communicationServerSync.lastAt < 15_000) return;
  Object.assign(communicationServerSync, { state: "loading", lastAt: now, error: "" });
  Promise.all([
    fetchWorkGraphActions({ type: "email.draft", limit: 200 }),
    fetchWorkGraphActions({ type: "email.send", limit: 200 }),
  ]).then(([draftResult, sendResult]) => {
    if (!draftResult?.ok || !sendResult?.ok) throw new Error(draftResult?.error || sendResult?.error || "work_action_list_failed");
    let changed = false;
    const actions = [...(Array.isArray(draftResult.actions) ? draftResult.actions : []), ...(Array.isArray(sendResult.actions) ? sendResult.actions : [])];
    for (const action of actions) {
      const payload = action?.payload && typeof action.payload === "object" ? action.payload : {};
      const isPreparedDraft = action.type === "email.draft";
      const serverDraftId = String(payload.clientDraftId || "").trim();
      const fallbackDraftId = String(action.idempotencyKey || "").match(/^crm-email:([^:]+):/)?.[1] || "";
      const localId = serverDraftId || fallbackDraftId || `${isPreparedDraft ? "server-draft" : "server-email"}-${action.id}`;
      const correlationLeadId = String(action.correlationId || "").match(/^crm-contact:(.+)$/)?.[1] || "";
      const threadLeadId = String(payload.threadId || "").match(/^crm-contact:(.+)$/)?.[1] || "";
      const leadId = String(payload.crmContactId || correlationLeadId || threadLeadId || "").trim();
      const providerReceipt = action.receipt?.providerReceipt || null;
      const next = {
        id: localId,
        ws,
        leadId,
        channel: "email",
        status: isPreparedDraft && action.status === "verified_complete" ? "draft" : providerReceipt?.deliveryStatus || action.status || "awaiting_approval",
        subject: String(payload.subject || ""),
        body: String(payload.body || ""),
        to: Array.isArray(payload.to) ? payload.to.map(String).slice(0, 50) : [],
        threadId: String(payload.threadId || providerReceipt?.threadId || "") || null,
        replyToMessageId: String(payload.replyToMessageId || "") || null,
        workActionId: action.id,
        providerReceipt,
        executionReceipt: action.receipt || null,
        serverBacked: true,
        preparedByPhantomBot: isPreparedDraft,
        createdAt: action.createdAt,
        updatedAt: action.updatedAt,
      };
      const existing = visible(store.state.communications).find((item) => item.workActionId === action.id || item.id === localId);
      const currentSignature = existing ? JSON.stringify([
        existing.status, existing.subject, existing.body, existing.leadId, existing.updatedAt,
        existing.providerReceipt?.lastEventAt, existing.providerReceipt?.replyCount,
      ]) : "";
      const nextSignature = JSON.stringify([
        next.status, next.subject, next.body, next.leadId, next.updatedAt,
        next.providerReceipt?.lastEventAt, next.providerReceipt?.replyCount,
      ]);
      if (existing && currentSignature === nextSignature) continue;
      if (existing) Object.assign(existing, next);
      else store.state.communications.unshift(next);
      changed = true;
    }
    Object.assign(communicationServerSync, { state: "ready", error: "" });
    if (changed) store.save();
    rerender();
  }).catch(() => {
    Object.assign(communicationServerSync, { state: "error", error: "Server email history could not be refreshed. Local drafts remain available." });
    rerender();
  });
}

function renderComms(el, rerender) {
  const ws = leadWorkspaceId();
  const drafts = store.state.communications.filter((item) => item.ws === ws).slice().sort((a, b) => new Date(b.updatedAt || b.createdAt) - new Date(a.updatedAt || a.createdAt));
  syncServerCommunicationActions(ws, rerender);
  const pending = store.state.approvals.filter((approval) => approval.ws === ws && approval.type === "send-message" && approval.status === "pending");
  const draftApprovalIds = new Set(drafts.map((item) => item.id));
  const awaiting = drafts.filter((item) => ["pending", "awaiting_approval"].includes(item.status)).length
    + pending.filter((approval) => !draftApprovalIds.has(approval.communicationId || approval.ref)).length;
  const providerAccepted = drafts.filter((item) => ["submitted", "delivered", "replied"].includes(item.status)).length;
  const replies = drafts.filter((item) => item.status === "replied").reduce((sum, item) => sum + Number(item.providerReceipt?.replyCount || 1), 0);
  el.innerHTML = `
    <section class="ops-summary" aria-label="Communication status">
      <article><span>Drafts</span><b>${drafts.filter((item) => item.status === "draft").length}</b><i>private working copy</i></article>
      <article><span>Waiting approval</span><b>${awaiting}</b><i>no send before decision</i></article>
      <article><span>Provider accepted</span><b>${providerAccepted}</b><i>verified message receipts</i></article>
      <article><span>Replies</span><b>${replies}</b><i>signed provider events</i></article>
    </section>
    ${isDatabaseSession() && communicationServerSync.error ? `<div class="ops-notice">${esc(communicationServerSync.error)}</div>` : ""}
    <div class="ws-toolbar"><p class="ws-note">One account-scoped queue for outbound drafts and replies. Approval changes a draft to send-ready; it does not invent a provider delivery receipt. Execution requires a verified provider, and delivery or reply states require signed events.</p></div>
    <div class="stack ops-stack">
      ${drafts.map((draft) => {
        const lead = visible(store.state.leads).find((item) => item.id === draft.leadId);
        const consent = leadConsentStatus(lead);
        const target = communicationTarget(lead, draft.channel, draft);
        const canQueue = draft.status === "draft" && draft.channel === "email" && consent === "opt-in" && Boolean(target);
        const latestReply = draft.providerReceipt?.events?.filter((event) => event.eventType === "replied" && event.replyPreview).slice(-1)[0] || null;
        const queueHint = consent !== "opt-in"
          ? "Record permission in Follow-up before approval."
          : draft.channel !== "email"
            ? "Verified execution is email-only right now. Add an email or use this draft manually."
            : "Add a real email address in Leads.";
        return `<article class="record record-wide ops-record">
          <div class="record-top">${wsTag(draft.ws)}<h4>${esc(lead?.name || lead?.company || "Contact unavailable")}</h4>${chip(draft.status)}</div>
          <p class="record-sub">${esc(draft.channel)} · ${target ? esc(target) : "destination missing"} · permission ${esc(consent)} · updated ${ago(draft.updatedAt || draft.createdAt)}</p>
          <p class="record-notes ops-message">${esc(draft.body)}</p>
          ${draft.providerReceipt ? `<div class="crm-provider-receipt"><span>${esc(draft.providerReceipt.provider)}</span><b>${esc(draft.providerReceipt.deliveryStatus)}</b><i>${Number(draft.providerReceipt.replyCount || 0)} repl${Number(draft.providerReceipt.replyCount || 0) === 1 ? "y" : "ies"}</i></div>${latestReply ? `<blockquote><small>LATEST REPLY</small>${esc(latestReply.replyPreview)}</blockquote>` : ""}` : ""}
          <div class="record-actions">
            ${draft.status === "draft" ? `<button class="btn" data-act="edit-comm" data-id="${esc(draft.id)}">Edit draft</button>` : ""}
            ${canQueue ? `<button class="btn btn-good" data-act="queue-comm" data-id="${esc(draft.id)}">Queue approval</button>` : ""}
            ${latestReply && target && draft.channel === "email" ? `<button class="btn" data-act="draft-reply" data-id="${esc(draft.id)}">Prepare reply</button>` : ""}
            ${draft.preparedByPhantomBot && draft.status === "awaiting_approval" ? `<span class="hint-inline">PhantomBot prepared this introduction. Review it in Approvals; nothing has been sent.</span>` : ""}
            ${draft.status === "draft" && !canQueue ? `<span class="hint-inline">${queueHint}</span>` : ""}
            ${draft.serverBacked ? `<span class="hint-inline">Server record · immutable history</span>` : `<button class="btn btn-quiet" data-act="remove-comm" data-id="${esc(draft.id)}">Remove draft</button>`}
          </div>
        </article>`;
      }).join("") || productStateHtml("empty", { title: "No communication drafts", detail: "Prepare one from Follow-up. Drafting stays private and does not require approval." })}
    </div>`;
  const find = (id) => visible(store.state.communications).find((item) => item.id === id);
  bindActions(el, {
    "edit-comm": (id) => {
      const draft = find(id); if (!draft) return;
      const body = prompt("Edit this draft:", draft.body || "");
      if (!body) return;
      draft.body = body.trim(); draft.updatedAt = new Date().toISOString();
      store.save(); rerender();
    },
    "queue-comm": async (id) => {
      const draft = find(id); if (!draft) return;
      const lead = visible(store.state.leads).find((item) => item.id === draft.leadId);
      const target = communicationTarget(lead, draft.channel, draft);
      if (draft.channel !== "email" || leadConsentStatus(lead) !== "opt-in" || !target) return;
      if (isDatabaseSession()) {
        const action = {
          type: "email.send",
          proposedBy: "user",
          rationale: `Send the reviewed CRM follow-up to ${lead.name || lead.company}.`,
          policy: { surface: "external", reversible: false, requiresApproval: true },
          payload: {
            to: [target],
            subject: draft.subject || `Video production support for ${lead.company || lead.name}`,
            body: draft.body,
            threadId: draft.threadId || undefined,
            replyToMessageId: draft.replyToMessageId || undefined,
            crmContactId: lead.id,
            clientDraftId: draft.id,
          },
        };
        const result = await proposeWorkGraphAction(action, {
          idempotencyKey: `crm-email:${draft.id}:${draft.updatedAt || draft.createdAt}`,
          correlationId: `crm-contact:${lead.id}`,
        }).catch((error) => ({ ok: false, error: error instanceof Error ? error.message : "work_action_create_failed" }));
        if (!result?.ok || !result.action) {
          operatorUi.notice = `Could not queue the email: ${String(result?.error || "unknown error")}`;
          rerender();
          return;
        }
        draft.status = result.action.status;
        draft.workActionId = result.action.id;
        draft.updatedAt = result.action.updatedAt || new Date().toISOString();
        operatorUi.notice = `Email queued for owner approval. Nothing was sent.`;
        pushActivity("Comms", `queued an email for owner approval through the verified work graph. Nothing was sent.`, draft.ws);
        store.save(); rerender();
        return;
      }
      const approval = { id: uid("app"), ws: draft.ws, type: "send-message", title: `Send ${draft.channel} follow-up to ${lead.name || lead.company}`, detail: `Target: ${target}. Exact draft: ${draft.body}`, ref: draft.id, communicationId: draft.id, status: "pending", requestedBy: "Comms", at: new Date().toISOString() };
      queueWorkspaceApproval(approval);
      draft.status = "pending"; draft.updatedAt = new Date().toISOString();
      pushActivity("Comms", `queued a ${draft.channel} draft for owner approval. Nothing was sent.`, draft.ws);
      store.save(); rerender();
    },
    "draft-reply": (id) => {
      const source = find(id); if (!source) return;
      const lead = visible(store.state.leads).find((item) => item.id === source.leadId);
      if (!lead?.email || !source.providerReceipt?.messageId) return;
      const existing = visible(store.state.communications).find((item) => item.replyToMessageId === source.providerReceipt.messageId && item.status === "draft");
      const draft = existing || {
        id: uid("comm"),
        ws: source.ws,
        leadId: source.leadId,
        channel: "email",
        status: "draft",
        createdAt: new Date().toISOString(),
        replyToMessageId: source.providerReceipt.messageId,
      };
      draft.subject = /^re:/i.test(source.subject || "") ? source.subject : `Re: ${source.subject || `Video production support for ${lead.company || lead.name}`}`;
      draft.body = draft.body || `Thanks for getting back to us. I’d be glad to continue the conversation. What timing, deliverables, and next decision should we plan around?`;
      draft.threadId = source.providerReceipt.threadId || null;
      draft.updatedAt = new Date().toISOString();
      if (!existing) store.state.communications.unshift(draft);
      operatorUi.notice = `Reply draft prepared for ${lead.name || lead.company}. Nothing was sent.`;
      pushActivity("Comms", `prepared a threaded reply draft for ${lead.name || lead.company}. Nothing was sent.`, draft.ws);
      store.save(); rerender();
    },
    "remove-comm": (id) => {
      const draft = find(id);
      store.state.communications = store.state.communications.filter((item) => item.id !== id || item.ws !== currentWs());
      if (draft) pushActivity("Comms", "removed a local communication draft.", draft.ws);
      store.save(); rerender();
    },
  });
}

let clientBusinessHistory = null;

function closeClientBusinessHistory() {
  const active = clientBusinessHistory;
  if (!active) return;
  clientBusinessHistory = null;
  active.request?.abort();
  active.recordCheck?.abort();
  active.write?.abort();
  const draft = clientWorkDrafts.get(active.contactId);
  if (draft) draft.busy = false;
  active.observer.disconnect();
  active.root.remove();
}

function mountClientBusinessHistory(slot, scope, contact) {
  if (!slot || !contact?.id || !crmUiCurrent(scope) || !canEditRelationships()) {
    closeClientBusinessHistory();
    return;
  }

  const contactId = contact.id;
  const clientLabel = [...new Set([contact.name, contact.company].filter(Boolean))].join(" · ");
  const previous = clientBusinessHistory;
  if (previous?.contactId === contactId && crmUiCurrent(previous.scope)) {
    slot.append(previous.root);
    if (previous.clientLabel !== clientLabel) {
      previous.clientLabel = clientLabel;
      previous.paint();
    }
    return;
  }

  closeClientBusinessHistory();
  const root = slot.ownerDocument.createElement("div");
  const observer = new MutationObserver(() => {
    if (!root.isConnected && clientBusinessHistory === active) closeClientBusinessHistory();
  });
  const active = { scope, contactId, clientLabel, root, observer, request: null, recordCheck: null, write: null, model: null, state: "loading", error: "", workReceipt: null };
  clientBusinessHistory = active;
  slot.append(root);
  observer.observe(root.ownerDocument.body, { childList: true, subtree: true });

  const current = () => clientBusinessHistory === active && root.isConnected
    && operatorUi.clientId === contactId && crmUiCurrent(scope) && canEditRelationships();
  const canSaveWork = () => {
    if (!current() || scope.ws !== "client-chicagoshots" || !scope.database || active.state === "denied") return false;
    const client = store.state.leads.find(row => row.ws === scope.ws && row.id === contactId);
    const inactive = ["lost", "archived", "inactive"];
    return isActiveClient(client) && ![client.status, client.type, client.crmStage]
      .some(value => inactive.includes(String(value || "").trim().toLowerCase()));
  };
  const destinations = { project: "#page/business-projects", invoice: "#page/money" };
  const paint = active.paint = () => {
    if (!current()) return;
    root.innerHTML = renderClientBusinessHistory({
      model: active.model, state: active.state, error: active.error, canDownload: true,
      canSaveWork: canSaveWork(), workDraft: clientWorkDrafts.get(contactId),
      today: invoiceIssuanceToday(), clientLabel: active.clientLabel, workReceipt: active.workReceipt,
      projectHref: () => destinations.project, invoiceHref: () => destinations.invoice,
      deliveryHref: () => destinations.project,
    });
  };

  function denyWork(message) {
    clientWorkDrafts.delete(contactId);
    active.model = null;
    active.workReceipt = null;
    active.state = "denied";
    active.error = message;
  }

  async function load() {
    if (!current()) return;
    active.request?.abort();
    active.recordCheck?.abort();
    active.recordCheck = null;
    const controller = new AbortController();
    active.request = controller;
    const matchesRequest = () => current() && active.request === controller;
    active.model = null;
    active.state = "loading";
    active.error = "";
    paint();
    try {
      const payload = await fetchClientBusinessHistory(contactId, { scope: scope.native, signal: controller.signal });
      if (!matchesRequest()) return;
      if (!payload?.ok && [401, 403].includes(payload?.status)) {
        denyWork("Owner or admin access is required to view this client’s work and invoices.");
      } else if (!payload?.ok) {
        active.state = "error";
        active.error = "This client’s saved history is unavailable.";
      } else {
        active.model = clientBusinessHistoryView(payload, { tenantId: scope.ws, contactId });
        active.state = "ready";
      }
    } catch {
      if (!matchesRequest()) return;
      active.state = "error";
      active.error = "This client’s saved history could not be verified.";
    } finally {
      if (matchesRequest()) {
        active.request = null;
        paint();
      }
    }
  }

  const workFormSelector = "[data-client-start-project-form], [data-client-completed-work-form]";
  const workLaunchSelector = "[data-client-history-start-project], [data-client-history-log-work]";
  function matchingWorkDraft(form) {
    const draft = clientWorkDrafts.get(contactId);
    return form && draft?.mode === (form.hasAttribute("data-client-start-project-form") ? "start" : "completed") ? draft : null;
  }

  function updateWorkDraft(form, draft) {
    const fields = new FormData(form);
    const dateField = draft.mode === "start" ? "dueOn" : "completedOn";
    const submittedDate = fields.get(dateField);
    Object.assign(draft, {
      title: String(fields.get("title") || ""),
      ...(submittedDate === null ? {} : { [dateField]: String(submittedDate || "") }),
      ...(draft.mode === "completed" ? { completionDateUnknown: fields.get("completionDateUnknown") === "yes" } : {}),
      notes: String(fields.get("notes") || ""),
    });
  }

  root.addEventListener("change", event => {
    const checkbox = event.target;
    if (!(checkbox instanceof HTMLInputElement) || checkbox.name !== "completionDateUnknown") return;
    const form = checkbox.closest(workFormSelector);
    const draft = matchingWorkDraft(form);
    if (!draft || draft.pending || draft.busy || !canSaveWork()) return;
    updateWorkDraft(form, draft);
    const dateInput = form.elements.namedItem("completedOn");
    if (dateInput instanceof HTMLInputElement) {
      dateInput.disabled = checkbox.checked;
      dateInput.required = !checkbox.checked;
    }
  });

  root.addEventListener("input", event => {
    const form = event.target.closest(workFormSelector);
    const draft = matchingWorkDraft(form);
    if (draft && canSaveWork() && !draft.pending && !draft.busy) updateWorkDraft(form, draft);
  });

  root.addEventListener("submit", async event => {
    const form = event.target.closest(workFormSelector);
    if (!form) return;
    event.preventDefault();
    const draft = matchingWorkDraft(form);
    if (!draft || !canSaveWork() || active.write || draft.busy) return;
    const mode = draft.mode;
    const starting = mode === "start";
    const dateField = starting ? "dueOn" : "completedOn";
    if (!draft.pending) {
      updateWorkDraft(form, draft);
      const title = draft.title.trim();
      const dateValid = starting ? validClientProjectTargetDate(draft.dueOn)
        : draft.completionDateUnknown || validInvoiceIssuedOn(draft.completedOn);
      if (!title || title.length > 180 || draft.notes.length > 6000 || !dateValid) {
        draft.error = !title || title.length > 180 ? "Enter a project title of up to 180 characters."
          : draft.notes.length > 6000 ? (starting ? "Keep the brief to 6,000 characters." : "Keep notes to 6,000 characters.")
            : starting ? "Choose a valid target date." : "Choose the actual completion date through today in Chicago, or mark it unknown.";
        paint();
        const field = !title || title.length > 180 ? "title" : draft.notes.length > 6000 ? "notes" : dateField;
        root.querySelector(`[name="${field}"]`)?.focus();
        return;
      }
      draft.pending = Object.freeze({ title,
        [dateField]: starting ? draft[dateField] : draft.completionDateUnknown ? null : draft[dateField],
        notes: draft.notes.trim(), requestId: crypto.randomUUID() });
    }
    const attempt = draft.pending;
    active.workReceipt = null;
    draft.error = "";
    draft.busy = true;
    const controller = new AbortController();
    active.write = controller;
    paint();

    const matches = () => current() && active.write === controller;
    const uncertainMessage = "The save could not be confirmed. Retrying will check the same project.";
    try {
      const options = { scope: scope.native, signal: controller.signal };
      const result = starting ? await startClientProject(contactId, attempt, options)
        : await logCompletedClientWork(contactId, attempt, options);
      if (!matches()) return;
      if (result.ok) {
        clientWorkDrafts.delete(contactId);
        active.workReceipt = { mode, projectId: result.record.id };
        await load();
      } else if ([401, 403].includes(result.status)) {
        denyWork(starting ? "Owner or admin access is required to start a project." : "Owner or admin access is required to log completed work.");
      } else if (result.uncertain) {
        draft.error = uncertainMessage;
      } else {
        draft.pending = null;
        draft.error = result.error || (starting ? "The project could not be saved. Check the details and try again."
          : "The completed work could not be saved. Check the details and try again.");
      }
    } catch {
      if (matches()) draft.error = uncertainMessage;
    } finally {
      if (matches()) {
        active.write = null;
        draft.busy = false;
        paint();
        const submitSelector = starting ? "[data-client-start-project-submit]" : "[data-client-completed-work-submit]";
        const noticeSelector = starting ? "[data-client-start-project-notice]" : "[data-client-completed-work-notice]";
        const launchSelector = starting ? "[data-client-history-start-project]" : "[data-client-history-log-work]";
        const focusTarget = clientWorkDrafts.has(contactId)
          ? root.querySelector(submitSelector)
          : root.querySelector(noticeSelector) ?? root.querySelector(launchSelector);
        focusTarget?.focus({ preventScroll: true });
      }
    }
  });

  root.addEventListener("click", async event => {
    if (!current()) return;
    if (event.target.closest("[data-client-history-retry]")) {
      if (!active.write) void load();
      return;
    }
    const launch = event.target.closest(workLaunchSelector);
    if (launch) {
      if (!canSaveWork() || active.state !== "ready" || clientWorkDrafts.has(contactId)) return;
      const starting = launch.hasAttribute("data-client-history-start-project");
      active.workReceipt = null;
      clientWorkDrafts.set(contactId, { mode: starting ? "start" : "completed", title: "", notes: "", error: "", busy: false, pending: null,
        ...(!starting ? { completionDateUnknown: false } : {}),
        ...(starting ? { dueOn: "" } : { completedOn: invoiceIssuanceToday() }) });
      paint();
      root.querySelector(workFormSelector)?.querySelector("[name='title']")?.focus();
      return;
    }
    if (event.target.closest("[data-client-start-project-cancel], [data-client-completed-work-cancel]")) {
      const draft = matchingWorkDraft(event.target.closest(workFormSelector));
      if (!canSaveWork() || !draft || draft.pending || draft.busy) return;
      clientWorkDrafts.delete(contactId);
      paint();
      root.querySelector(draft.mode === "start" ? "[data-client-history-start-project]" : "[data-client-history-log-work]")?.focus();
      return;
    }
    const download = event.target.closest("[data-client-history-receipt-download]");
    if (download) {
      const id = download.dataset.clientHistoryReceiptDownload;
      const payment = active.model?.invoices?.flatMap(invoice => invoice.payments ?? []).find(row => row.id === id);
      const status = root.querySelector("[data-client-history-download-status]");
      if (status) status.textContent = "";
      void downloadFinanceReceipt(download, id, payment?.receipt, scope.ws, current).catch(error => {
        if (status && current()) status.textContent = error.message || "The receipt could not be downloaded.";
      });
      return;
    }
    const link = event.target.closest("[data-client-history-open-project], [data-client-history-open-invoice], [data-client-history-open-delivery]");
    if (!link) return;
    event.preventDefault();
    const { clientHistoryOpenProject, clientHistoryOpenInvoice, clientHistoryOpenDelivery } = link.dataset;
    const delivery = clientHistoryOpenDelivery
      ? active.model?.deliveries?.items.find(row => row.id === clientHistoryOpenDelivery) : null;
    if (clientHistoryOpenDelivery && !delivery) return;
    const kind = clientHistoryOpenProject || delivery ? "project" : "invoice";
    const recordId = delivery?.projectId || clientHistoryOpenProject || clientHistoryOpenInvoice;
    const list = kind === "project" ? active.model?.projects : active.model?.invoices;
    const record = list?.find(row => row.id === recordId);
    if (!record) return;
    const status = root.querySelector(delivery ? "[data-client-history-delivery-open-status]" : "[data-client-history-invoice-open-status]");
    active.recordCheck?.abort();
    active.recordCheck = null;
    for (const message of root.querySelectorAll("[data-client-history-invoice-open-status], [data-client-history-delivery-open-status]")) {
      message.textContent = "";
    }
    const linkedProjectId = record.linkedProjectId;
    if (linkedProjectId || delivery) {
      const controller = new AbortController();
      active.recordCheck = controller;
      const checking = () => current() && active.recordCheck === controller && !controller.signal.aborted;
      if (status) status.textContent = delivery ? "Checking the saved delivery…" : "Checking the saved project link…";
      try {
        const response = await fetchClientBusinessHistory(contactId, { scope: scope.native, signal: controller.signal });
        if (!checking()) return;
        if (!response?.ok && [401, 403].includes(response?.status)) {
          denyWork("Owner or admin access is required to view this client’s work and invoices.");
          paint();
          return;
        }
        const latest = clientBusinessHistoryView(response, { tenantId: scope.ws, contactId });
        if (delivery) {
          const stillCurrent = latest.deliveries?.items.some(row =>
            row.id === delivery.id && row.projectId === recordId && row.deliveredOn === delivery.deliveredOn);
          if (!stillCurrent) {
            const restoreFocus = root.ownerDocument.activeElement === link;
            if (latest.deliveries !== undefined) {
              active.model = latest;
              paint();
            }
            const notice = root.querySelector("[data-client-history-delivery-open-status]");
            if (notice) notice.textContent = latest.deliveries
              ? "This delivery changed. Review the current history."
              : "Saved deliveries could not be verified. Refresh history to check again.";
            if (restoreFocus) {
              const updatedLink = [...root.querySelectorAll("[data-client-history-open-delivery]")]
                .find(anchor => anchor.dataset.clientHistoryOpenDelivery === delivery.id);
              if (updatedLink) updatedLink.focus({ preventScroll: true });
              else if (notice) {
                notice.tabIndex = -1;
                notice.focus({ preventScroll: true });
              }
            }
            return;
          }
        } else if (!latest.invoices?.some(row => row.id === recordId && row.linkedProjectId === linkedProjectId)) {
          throw new Error("Saved project link changed.");
        }
      } catch {
        if (checking() && status) status.textContent = delivery
          ? "This saved delivery could not be verified. Refresh history to check again."
          : "The invoice’s project link could not be verified. Refresh history to check again.";
        return;
      } finally {
        if (active.recordCheck === controller) active.recordCheck = null;
      }
      if (status) status.textContent = "";
    }
    window.dispatchEvent(new CustomEvent("pf:open-client-history-record", { detail: {
      kind, recordId, contactId, tenantId: scope.ws, ...(linkedProjectId ? { linkedProjectId } : {}),
      ...(delivery ? { deliveryId: delivery.id, deliveredOn: delivery.deliveredOn } : {}),
    } }));
  });
  void load();
}

function renderClients(el, rerender) {
  const scope = crmUiScope();
  const ws = leadWorkspaceId();
  const clients = store.state.leads.filter((lead) => lead.ws === ws && isActiveClient(lead)).slice().sort((a, b) => String(a.company || a.name).localeCompare(String(b.company || b.name)));
  const selected = clients.find((lead) => lead.id === operatorUi.clientId) || (!operatorUi.clientId ? clients[0] : null) || null;
  if (selected && selected.id !== operatorUi.clientId) operatorUi.clientId = selected.id;
  const chicagoShots = ws === "client-chicagoshots";
  const showHistory = chicagoShots && scope.database && canEditRelationships() && currentTenantId() === ws;
  const proposals = selected ? visible(store.state.proposals).filter((item) => [item.client, item.contact].some((value) => String(value || "").toLowerCase() === String(selected.company || selected.name || "").toLowerCase())) : [];
  const bookings = selected ? visible(store.state.bookings).filter((item) => String(item.client || "").toLowerCase().includes(String(selected.name || selected.company || "").toLowerCase())) : [];
  const activity = selected ? visible(store.state.activity).filter((item) => String(item.text || "").toLowerCase().includes(String(selected.name || selected.company || "").toLowerCase())).slice(0, 8) : [];
  el.innerHTML = `
    ${chicagoShots ? "" : '<div class="ws-toolbar"><p class="ws-note">Active relationships only: contact, permission, value, next step, offers, bookings, and recent evidence.</p></div>'}
    <div class="ops-client-layout">
      <div class="ops-client-list">
        ${chicagoShots && clients.length ? `<label class="ops-client-search">Find a client<input type="search" data-client-directory-search maxlength="160" value="${esc(operatorUi.clientQuery)}" placeholder="Name or company"></label>` : ""}
        ${clients.map((lead) => `<button class="ops-client-row ${selected?.id === lead.id ? "is-active" : ""}" data-act="select-client" data-id="${esc(lead.id)}" aria-pressed="${selected?.id === lead.id}"><span>${esc(lead.name || lead.company)}</span><b>${esc(lead.company || statusLabel(lead.status))}</b><i>${fmtMoney(lead.value || 0)}</i></button>`).join("") || empty(chicagoShots ? "No clients saved. Add a contact as a client." : "No active clients yet. Mark a proposal won and the relationship will move here.")}
        ${chicagoShots && clients.length ? '<p class="ws-note" data-client-directory-empty hidden>No clients match this search.</p>' : ""}
      </div>
      <section class="ops-client-360">
        ${selected ? `
          <header><div class="crm-avatar is-large">${crmAvatar(selected)}</div><div><p>${esc(statusLabel(selected.status))}</p><h3>${esc(selected.name || selected.company)}</h3><span>${esc(selected.company || "Independent contact")}</span></div></header>
          ${showHistory ? '<div data-client-history-slot></div>' : ""}
          <div class="ops-summary ops-summary-compact">
            <article><span>Relationship value</span><b>${fmtMoney(selected.value || 0)}</b><i>${proposals.length} offer${proposals.length === 1 ? "" : "s"}</i></article>
            <article><span>Bookings</span><b>${bookings.length}</b><i>${bookings.filter((item) => item.status !== "confirmed").length} open</i></article>
            <article><span>Permission</span><b>${esc(leadConsentStatus(selected))}</b><i>${selected.lastTouch ? `last touch ${ago(selected.lastTouch)}` : "no touch recorded"}</i></article>
          </div>
          <div class="crm-detail-grid">
            <span><b>Email</b><i>${esc(selected.email || "Missing")}</i></span><span><b>Phone</b><i>${esc(selected.phone || "Missing")}</i></span>
            <span><b>Next step</b><i>${esc(selected.next || "Not set")}</i></span><span><b>Due</b><i>${esc(dueLabel(selected))}</i></span>
          </div>
          ${crmContactEmailTrail(selected)}
          ${canEditRelationships() ? `<div class="record-actions"><button class="btn btn-primary" data-act="edit-client" data-id="${esc(selected.id)}">Edit client</button><button class="btn" data-act="client-followup" data-id="${esc(selected.id)}">Schedule follow-up</button><button class="btn btn-quiet" data-act="return-to-lead" data-id="${esc(selected.id)}">Return to pipeline</button></div>` : ""}
          <h3 class="ws-subhead">Recent evidence</h3>
          <div class="ops-timeline">${activity.map((item) => `<article><span>${esc(item.who)}</span><b>${esc(item.text)}</b><i>${fmtDateTime(item.at)}</i></article>`).join("") || empty("No activity mentions this client yet.")}</div>
        ` : productStateHtml("empty", { title: operatorUi.clientId ? "Linked client unavailable" : "No client selected", detail: operatorUi.clientId ? "This linked CRM contact is not available in the active client list." : "Add a client to see their contact details." })}
      </section>
    </div>`;
  const find = (id) => visible(store.state.leads).find((lead) => lead.ws === ws && lead.id === id);
  const search = el.querySelector("[data-client-directory-search]");
  if (search) {
    const rows = [...el.querySelectorAll('[data-act="select-client"]')];
    const status = el.querySelector("[data-client-directory-empty]");
    const filter = () => {
      const query = operatorUi.clientQuery.trim().toLowerCase();
      const ids = new Set(clients.filter(client => [client.name, client.company].some(value => String(value || "").toLowerCase().includes(query))).map(client => client.id));
      for (const row of rows) row.hidden = !ids.has(row.dataset.id);
      status.hidden = ids.size > 0;
    };
    search.addEventListener("input", () => { if (crmUiCurrent(scope)) { operatorUi.clientQuery = search.value; filter(); } });
    filter();
  }
  mountClientBusinessHistory(el.querySelector("[data-client-history-slot]"), scope, selected);
  bindCrmActions(el, {
    "select-client": (id) => {
      if (!clients.some(client => client.id === id)) return;
      operatorUi.clientId = id;
      rerender();
      const selectedButton = [...el.ownerDocument.querySelectorAll('[data-act="select-client"]')].find(button => button.dataset.id === id && !button.hidden);
      selectedButton?.focus({ preventScroll: true });
    },
    "email-audit": () => { setRelationshipView("followups"); rerender(); },
    "edit-client": (id) => {
      if (!find(id) || !canEditRelationships()) return;
      relationshipsUi.editingId = id;
      relationshipsUi.editorValues = null;
      relationshipsUi.editorOpen = true;
      relationshipsUi.settingsOpen = false;
      rerender();
    },
    "client-followup": (id) => {
      const lead = find(id); if (!lead || !canEditRelationships()) return;
      const prefs = relationshipPreferences();
      return patchCrmLead(lead, { dueAt: new Date(Date.now() + prefs.followUpDays * 86400000).toISOString(), ...(!lead.next ? { nextStep: 'Check in and confirm the next milestone' } : {}) }, { scope, rerender, after: () => setRelationshipView('followups') });
    },
    "return-to-lead": (id) => {
      const lead = find(id); if (!lead || !canEditRelationships()) return;
      return patchCrmLead(lead, { status: 'follow-up', type: 'prospect', crmStage: 'Follow-up' }, { scope, rerender, after: () => { setCrmSelection(id); setRelationshipView('leads'); } });
    },
  }, scope);
}

function syncCrmEmailConnection(ws, rerender) {
  if (crmEmailUi.scope !== ws) Object.assign(crmEmailUi, { scope: ws, state: "checking", provider: "", message: "", loading: false });
  if (crmEmailUi.loading || crmEmailUi.state !== "checking") return;
  crmEmailUi.loading = true;
  let fallbackTimer = 0;
  const statusFallback = new Promise((resolve) => {
    fallbackTimer = window.setTimeout(() => resolve({
      state: "error",
      provider: "",
      message: "The inbox status check timed out. Use Connection settings to check again.",
      sendReady: false,
      trackingReady: false,
      replySyncReady: false,
    }), 4_500);
  });
  Promise.race([getEmailConnectionSnapshot(), statusFallback]).then((snapshot) => {
    Object.assign(crmEmailUi, snapshot);
  }).catch(() => {
    crmEmailUi.state = "error";
    crmEmailUi.message = "Inbox status is unavailable. Use Connection settings to check again.";
  }).finally(() => {
    window.clearTimeout(fallbackTimer);
    crmEmailUi.loading = false;
    rerender();
  });
}

function renderRelationships(el, rerender) {
  const ws = leadWorkspaceId();
  const scope = crmUiScope(ws);
  const repaint = () => { if (crmUiCurrent(scope) && el.isConnected !== false) renderRelationships(el, rerender); };
  syncRelationshipUiScope(ws);
  syncCrmSelectionScope(ws);
  syncServerCrm(ws, repaint);
  syncCrmEmailConnection(ws, repaint);
  syncServerCommunicationActions(ws, repaint);
  const settings = workspaceCrmSettings(ws);
  const prefs = relationshipPreferences(settings);
  const canEdit = canEditRelationships();
  const records = store.state.leads.filter((lead) => lead.ws === ws);
  const activeClients = records.filter(isActiveClient);
  const leads = records.filter((lead) => !isActiveClient(lead));
  const followUps = records.filter(isFollowUpRelationship);
  const dueNow = followUps.filter((lead) => lead.due && daysUntil(lead.due) <= 0).length;
  const pipelineValue = records.filter((lead) => lead.status !== "lost").reduce((sum, lead) => sum + Number(lead.value || 0), 0);
  const publishedEmails = records.filter((lead) => Boolean(lead.email)).length;
  const permissionReady = records.filter((lead) => crmEmailPermissionReady(lead, settings)).length;
  const communications = store.state.communications.filter((item) => item.ws === ws);
  const drafts = communications.filter((item) => item.status === "draft").length;
  const pendingSends = communications.filter((item) => ["pending", "awaiting_approval"].includes(item.status)).length;
  const providerReceipts = communications.filter((item) => Boolean(item.providerReceipt?.messageId)).length;
  const providerReplies = communications.reduce((sum, item) => sum + Number(item.providerReceipt?.replyCount || 0), 0);
  const autopilot = leadsUi.autopilot && typeof leadsUi.autopilot === "object" ? leadsUi.autopilot : null;
  const outcomes = autopilot?.outcomes || {};
  const verifiedEmailCount = Math.max(Number(outcomes.sent || 0), providerReceipts);
  const verifiedReplyCount = Math.max(Number(outcomes.replied || 0), providerReplies);
  const autopilotRunning = autopilot?.state === "running";
  const autopilotBlockers = Array.isArray(autopilot?.blockers) ? autopilot.blockers : [];
  const emailConnected = crmEmailUi.state === "connected";
  const emailAvailable = crmEmailUi.state === "available";
  const emailChecking = crmEmailUi.state === "checking" && crmEmailUi.loading;
  const emailStatusUnavailable = crmEmailUi.state === "error";
  const preferredEmail = settings.brain?.autopilot?.preferredEmailProvider === "outlook" ? "Outlook" : "Gmail";
  const setupBlockerCount = autopilotRunning ? 0 : Math.max(autopilotBlockers.length, emailConnected ? 0 : 1);
  const emailTitle = autopilotRunning
    ? "Autopilot running — only exceptions need you"
    : emailConnected
      ? `${crmEmailUi.provider || "Inbox"} connected · autopilot setup incomplete`
    : emailAvailable
      ? "Inbox ready to connect"
      : emailChecking
        ? "Checking inbox connection"
        : emailStatusUnavailable ? "Inbox status unavailable" : `${preferredEmail} connection required`;
  const emailDetail = autopilotRunning
    ? "PhantomBot qualifies, sends under the standing account policy, watches provider receipts, schedules follow-ups, and stops on replies, opt-outs, or bounces."
    : autopilotBlockers[0]
      ? autopilotBlockers[0]
      : emailConnected
        ? "Complete the sender identity once. Routine outreach will then run without per-email monitoring."
    : emailAvailable
      ? "Connect Gmail or Outlook to enable approved sending, delivery events, and reply sync for this account."
      : crmEmailUi.message || "Drafting and approvals are live; a secure email broker is required for provider sending, tracking, and replies.";
  const editing = relationshipsUi.editingId ? records.find((lead) => lead.id === relationshipsUi.editingId) || null : null;
  const clientDirectoryOpen = ws === "client-chicagoshots" && relationshipsUi.view === "clients";
  const hasScopedImport = scope.database && ws === "client-chicagoshots" && canEdit;
  el.innerHTML = `
    <div class="crm-app" data-crm-account="${esc(ws)}">
      <section class="crm-desk-head">
        <div class="crm-desk-title"><span>${esc(prefs.pipelineName)}${canEdit ? "" : " · View only"}</span></div>
        <div class="crm-overview-actions">
          ${canEdit ? `<button class="btn btn-primary" type="button" data-crm-add>+ Add contact</button><button class="btn" type="button" data-crm-import-pick>Import CSV</button><input type="file" accept=".csv,text/csv" data-crm-import hidden />` : ""}
          <button class="btn" type="button" data-crm-export ${records.length ? "" : "disabled"}>Export</button>
          <button class="btn btn-quiet" type="button" data-crm-settings>Customize</button>
        </div>
      </section>
      ${hasScopedImport && relationshipsUi.importReview ? chicagoShotsImportReviewMarkup() : ""}
      ${clientDirectoryOpen ? "" : `<section class="crm-metrics" aria-label="Relationship summary">
        <article><span>Pipeline</span><b>${leads.filter((lead) => lead.status !== "lost").length.toLocaleString()}</b><i>${fmtMoney(pipelineValue)}</i></article>
        <article><span>Clients</span><b>${activeClients.length.toLocaleString()}</b><i>active</i></article>
        <article><span>Due now</span><b>${dueNow.toLocaleString()}</b><i>${followUps.length.toLocaleString()} follow-ups</i></article>
        <article><span>Email found</span><b>${publishedEmails.toLocaleString()}</b><i>${permissionReady} permission-ready</i></article>
      </section>
      <section class="crm-mail-status is-${esc(crmEmailUi.state)}" aria-label="Email automation status">
        <div class="crm-mail-icon">@</div>
        <div><b>${esc(emailTitle)}</b><span>${esc(emailDetail)}</span></div>
        <div class="crm-mail-counts"><span><b>${verifiedEmailCount}</b> email sent</span><span><b>${Number(outcomes.followUpNeeded || 0)}</b> follow-up needed</span><span><b>${verifiedReplyCount}</b> replies</span><span><b>${setupBlockerCount}</b> setup blocker${setupBlockerCount === 1 ? "" : "s"}</span></div>
        <button class="btn" type="button" ${emailConnected ? "data-crm-settings" : `data-open-ws="settings" data-settings-target="media" data-settings-focus="Email"`}>${autopilotRunning ? "Autopilot settings" : emailConnected ? "Finish once" : emailAvailable ? `Connect ${preferredEmail}` : "Connection settings"}</button>
      </section>`}
      ${leadsUi.notice && !(hasScopedImport && relationshipsUi.importReview) ? `<div class="ops-notice" role="status" aria-live="polite">${esc(leadsUi.notice)}</div>` : ""}
      ${crmMutationMarkup()}
      ${relationshipsUi.editorOpen ? contactEditorHtml(editing, prefs, canEdit) : ""}
      ${relationshipsUi.settingsOpen ? relationshipSettingsHtml(settings, prefs, canEdit) : ""}
      <div class="crm-view-tabs" role="tablist" aria-label="Relationship view">
        <button type="button" role="tab" data-relationship-tab="leads" class="${relationshipsUi.view === "leads" ? "is-active" : ""}" aria-selected="${relationshipsUi.view === "leads"}"><span>${esc(prefs.leadsLabel)}</span><b>${leads.length}</b></button>
        <button type="button" role="tab" data-relationship-tab="clients" class="${relationshipsUi.view === "clients" ? "is-active" : ""}" aria-selected="${relationshipsUi.view === "clients"}"><span>${esc(prefs.clientsLabel)}</span><b>${activeClients.length}</b></button>
        <button type="button" role="tab" data-relationship-tab="followups" class="${relationshipsUi.view === "followups" ? "is-active" : ""}" aria-selected="${relationshipsUi.view === "followups"}"><span>${esc(prefs.followupsLabel)}</span><b>${followUps.length}</b></button>
      </div>
      <div class="crm-view-body" data-relationship-body></div>
    </div>`;
  const body = el.querySelector("[data-relationship-body]");
  if (relationshipsUi.view === "clients") renderClients(body, repaint);
  else if (relationshipsUi.view === "followups") renderFollowUp(body, repaint);
  else renderLeads(body, repaint);
  el.querySelectorAll("[data-relationship-tab]").forEach((button) => button.addEventListener("click", () => {
    if (!crmUiCurrent(scope)) return;
    setRelationshipView(button.dataset.relationshipTab);
    repaint();
  }));
  el.querySelector("[data-crm-add]")?.addEventListener("click", () => {
    if (!crmUiCurrent(scope) || !canEditRelationships()) return;
    relationshipsUi.editorValues = null;
    relationshipsUi.editorOpen = true;
    relationshipsUi.editingId = "";
    relationshipsUi.settingsOpen = false;
    repaint();
  });
  el.querySelectorAll("[data-crm-settings]").forEach((button) => button.addEventListener("click", () => {
    if (!crmUiCurrent(scope)) return;
    relationshipsUi.settingsOpen = !relationshipsUi.settingsOpen;
    relationshipsUi.editorOpen = false;
    relationshipsUi.editingId = "";
    repaint();
  }));
  el.querySelector("[data-crm-editor-close]")?.addEventListener("click", () => {
    if (!crmUiCurrent(scope)) return;
    relationshipsUi.editorValues = null;
    relationshipsUi.editorOpen = false;
    relationshipsUi.editingId = "";
    repaint();
  });
  el.querySelector("[data-crm-settings-close]")?.addEventListener("click", () => {
    if (!crmUiCurrent(scope)) return;
    relationshipsUi.settingsValues = null;
    relationshipsUi.settingsOpen = false;
    repaint();
  });
  el.querySelector("[data-crm-export]")?.addEventListener("click", () => exportRelationshipCsv(records, leadWorkspaceName(ws)));

  const contactForm = el.querySelector("[data-crm-contact-form]");
  if (relationshipsUi.editorValues?.id === (contactForm?.dataset.contactId || '')) restoreCrmForm(contactForm, relationshipsUi.editorValues.values);
  contactForm?.addEventListener('input', () => { if (crmUiCurrent(scope)) relationshipsUi.editorValues = { id: contactForm.dataset.contactId || '', values: crmFormValues(contactForm) }; });
  contactForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!crmUiCurrent(scope) || !canEditRelationships() || relationshipsUi.busy) return;
    const contactId = contactForm.dataset.contactId || "";
    const existing = records.find((record) => record.id === contactId) || null;
    const payload = relationshipFormPayload(contactForm, existing);
    if (!payload.name) return;
    relationshipsUi.editorValues = { id: contactId, values: crmFormValues(contactForm) };
    const baseline = existing ? crmPayload(existing) : null;
    const changes = existing ? Object.fromEntries(Object.entries(payload).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(baseline[key]))) : payload;
    const localId = existing?.id || uid('lead');
    return runCrmMutation({ key: `${ws}:contact:${existing?.id || 'new'}`, contactId, create: !existing, scope, rerender: repaint, form: contactForm,
      request: () => scope.database ? (existing ? updateOrgCrmContact(existing.id, changes, { scope: scope.native }) : createOrgCrmContact(payload, { scope: scope.native })) : { ok: true, contact: { ...payload, id: localId, ws } },
      commit: result => {
      const saved = result.contact;
      const target = existing ? store.state.leads.find(row => row.ws === ws && row.id === existing.id) : { id: saved.id, ws, proposalId: null, owner: 'CRM' };
      if (!target) throw new Error('The original contact is no longer available. Reload saved contacts.');
      applyContactView(target, saved, ws);
      if (!existing) store.state.leads.unshift(target);
      setCrmSelection(target.id);
      operatorUi.clientId = isActiveClient(target) ? target.id : operatorUi.clientId;
      setRelationshipView(isActiveClient(target) ? "clients" : "leads");
      leadsUi.notice = `${target.name || target.company} ${existing ? "updated" : "added"}${scope.database ? '' : ' locally in this browser'} in ${leadWorkspaceName(ws)}.`;
      pushActivity("Relationships", `${existing ? "updated" : "created"} ${target.name || target.company}.`, ws);
      relationshipsUi.editorOpen = false;
      relationshipsUi.editingId = "";
      relationshipsUi.editorValues = null;
    } });
  });

  const settingsForm = el.querySelector("[data-crm-settings-form]");
  restoreCrmForm(settingsForm, relationshipsUi.settingsValues);
  settingsForm?.addEventListener('input', () => { if (crmUiCurrent(scope)) relationshipsUi.settingsValues = crmFormValues(settingsForm); });
  settingsForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!crmUiCurrent(scope) || !canEditRelationships() || relationshipsUi.busy) return;
    const data = new FormData(settingsForm);
    const crmPreferences = {
      pipelineName: cleanCrmLabel(data.get("pipelineName"), CRM_DEFAULTS.pipelineName, 70),
      leadsLabel: cleanCrmLabel(data.get("leadsLabel"), CRM_DEFAULTS.leadsLabel),
      clientsLabel: cleanCrmLabel(data.get("clientsLabel"), CRM_DEFAULTS.clientsLabel),
      followupsLabel: cleanCrmLabel(data.get("followupsLabel"), CRM_DEFAULTS.followupsLabel),
      defaultValue: Math.max(0, Math.min(100000000, Math.round(Number(data.get("defaultValue")) || 0))),
      followUpDays: Math.max(1, Math.min(365, Math.round(Number(data.get("followUpDays")) || 3))),
      defaultSource: cleanCrmLabel(data.get("defaultSource"), CRM_DEFAULTS.defaultSource, 160),
      defaultNextStep: cleanCrmLabel(data.get("defaultNextStep"), CRM_DEFAULTS.defaultNextStep, 600),
      defaultTags: splitCrmList(data.get("defaultTags"), 12),
    };
    const updated = {
      dailyPullTarget: Math.max(1, Math.min(2000, Math.round(Number(data.get("dailyPullTarget")) || 5))),
      sourceMode: settings.sourceMode || "manual",
      notes: settings.notes || "",
      brain: {
        ...(settings.brain || {}),
        kind: "phantomforce_org_crm_brain",
        version: 3,
        crmPreferences,
        autopilot: {
          ...((settings.brain?.autopilot && typeof settings.brain.autopilot === "object") ? settings.brain.autopilot : {}),
          enabled: String(data.get("autopilotEnabled")) === "true",
          mode: "exceptions-only",
          preferredEmailProvider: String(data.get("autopilotEmailProvider")) === "outlook" ? "outlook" : "gmail",
          standingApproval: String(data.get("autopilotEnabled")) === "true",
          automaticInitialOutreach: String(data.get("autopilotEnabled")) === "true",
          automaticFollowUps: String(data.get("autopilotEnabled")) === "true",
          automaticReplies: false,
          dailySendLimit: Math.max(1, Math.min(25, Math.round(Number(data.get("autopilotDailyLimit")) || 10))),
          followUpAfterDays: Math.max(2, Math.min(30, Math.round(Number(data.get("autopilotFollowUpDays")) || 5))),
          maxFollowUps: Math.max(0, Math.min(2, Math.round(Number(data.get("autopilotMaxFollowUps")) || 0))),
          permissionMode: String(data.get("autopilotPermissionMode")) === "public-business" ? "public-business" : "opt-in-only",
          senderName: String(data.get("autopilotSenderName") || "").trim().slice(0, 120),
          senderBusiness: String(data.get("autopilotSenderBusiness") || "").trim().slice(0, 120),
          senderWebsite: String(data.get("autopilotSenderWebsite") || "").trim().slice(0, 300),
          senderPostalAddress: String(data.get("autopilotPostalAddress") || "").trim().slice(0, 300),
          authorizedAt: new Date().toISOString(),
        },
        updatedAt: new Date().toISOString(),
      },
    };
    relationshipsUi.settingsValues = crmFormValues(settingsForm);
    return runCrmMutation({ key: `${ws}:settings`, scope, rerender: repaint, form: settingsForm,
      request: () => scope.database ? saveOrgCrmSettings(updated, { scope: scope.native }) : { ok: true, settings: updated },
      commit: result => {
      if (!result.settings) throw new Error('The CRM did not return saved settings.');
      store.state.crmSettings[ws] = result.settings;
      leadsUi.autopilot = null;
      leadsUi.notice = `CRM defaults saved${scope.database ? '' : ' locally in this browser'} for ${leadWorkspaceName(ws)}.`;
      relationshipsUi.settingsOpen = false;
      relationshipsUi.settingsValues = null;
    } });
  });

  el.querySelector("[data-crm-import-pick]")?.addEventListener("click", () => {
    if (crmUiCurrent(scope) && canEditRelationships() && !relationshipsUi.importBusy) el.querySelector("[data-crm-import]")?.click();
  });
  el.querySelector("[data-crm-import]")?.addEventListener("change", async (event) => {
    const file = event.currentTarget.files?.[0];
    if (!file || !crmUiCurrent(scope) || !canEditRelationships() || relationshipsUi.importBusy || crmFailures.get(`${scope.ws}:import`)?.uncertain) return;
    relationshipsUi.importBusy = true;
    relationshipsUi.importReview = null;
    let imports;
    try { imports = parseRelationshipCsv(await file.text(), hasScopedImport ? Infinity : 500); assertCrmUiScope(scope); }
    catch (error) { if (crmUiCurrent(scope)) { relationshipsUi.importBusy = false; leadsUi.notice = 'The CSV could not be read in this organization. No import was started.'; repaint(); } return; }
    if (!imports.length) {
      leadsUi.notice = "No valid contacts were found. Include a Name or Contact column in the CSV.";
      relationshipsUi.importBusy = false;
      repaint();
      return;
    }
    if (hasScopedImport) {
      if (imports.length > 500) {
        relationshipsUi.importBusy = false;
        leadsUi.notice = "Choose a CSV with up to 500 relationship rows.";
        repaint();
        return;
      }
      const review = { fileName: file.name, rows: imports, preview: null };
      relationshipsUi.importReview = review;
      await loadChicagoShotsImportPreview(review, scope, repaint);
      if (crmUiCurrent(scope) && relationshipsUi.importReview === review) el.querySelector("[data-crm-import-review] h3")?.focus();
      return;
    }
    if (!window.confirm(`Import ${imports.length} relationship${imports.length === 1 ? "" : "s"} into ${leadWorkspaceName(ws)}?`)) { relationshipsUi.importBusy = false; return; }
    if (!crmUiCurrent(scope)) return;
    repaint();
    let created = 0;
    let failed = 0;
    let uncertain = false;
    const batchId = uid('crm-import');
    for (const payload of imports) {
      const localId = uid('lead');
      const result = await runCrmMutation({ key: `${ws}:import:${batchId}:${created + failed}`, scope, create: true, rerender: repaint,
        request: () => scope.database ? createOrgCrmContact(payload, { scope: scope.native }) : { ok: true, contact: { ...payload, id: localId, ws } },
        commit: result => {
        const view = result.contact;
        store.state.leads.unshift(applyContactView({ id: view.id, ws, proposalId: null, owner: "CRM" }, view, ws));
        leadsUi.notice = `Saved imported relationship: ${view.name || view.organization || view.company}.`;
      } });
      if (!crmUiCurrent(scope)) return;
      if (result.ok) created++;
      else { failed++; uncertain = Boolean(result.uncertain); if (uncertain || [401,403].includes(result.error?.result?.status)) break; }
    }
    if (!crmUiCurrent(scope)) return;
    relationshipsUi.importBusy = false;
    const unattempted = imports.length - created - failed;
    leadsUi.notice = `Confirmed ${created} imported relationship${created === 1 ? "" : "s"}${scope.database ? '' : ' locally in this browser'}${failed ? ` · ${failed} not confirmed` : ""}${unattempted ? ` · ${unattempted} not attempted` : ''}.${uncertain ? ' Attention: import stopped after an uncertain response. Reload and check saved contacts before importing again.' : ''}`;
    if (uncertain) crmFailures.set(`${ws}:import`, { scope, message: leadsUi.notice, uncertain: true, retryable: false });
    if (created) pushActivity("Relationships", `imported ${created} CRM relationship${created === 1 ? "" : "s"}.`, ws);
    store.save(); repaint();
  });
  el.querySelector("[data-crm-import-cancel]")?.addEventListener("click", () => {
    if (!crmUiCurrent(scope) || relationshipsUi.importBusy) return;
    relationshipsUi.importReview = null;
    leadsUi.notice = "";
    repaint();
    el.querySelector("[data-crm-import-pick]")?.focus();
  });
  el.querySelector("[data-crm-import-refresh]")?.addEventListener("click", () => {
    const review = relationshipsUi.importReview;
    if (!crmUiCurrent(scope) || !canEditRelationships() || !review || review.preview || relationshipsUi.importBusy) return;
    void loadChicagoShotsImportPreview(review, scope, repaint);
  });
  el.querySelector("[data-crm-import-apply]")?.addEventListener("click", async () => {
    const review = relationshipsUi.importReview;
    if (!crmUiCurrent(scope) || !canEditRelationships() || !review?.preview || relationshipsUi.importBusy) return;
    relationshipsUi.importBusy = true;
    repaint();
    try {
      const result = await applyChicagoShotsCrmImport(review.rows, review.preview, { scope: scope.native });
      assertCrmUiScope(scope);
      if (result.ok) {
        relationshipsUi.importReview = null;
        leadsUi.notice = `Imported ${result.created} into ChicagoShots · ${result.skipped} skipped.`;
        invalidateOrgCrmCache(ws);
      } else {
        review.preview = null;
        leadsUi.notice = result.status === 409
          ? "This import preview is out of date. Refresh it before importing."
          : "CRM could not confirm this import. Refresh the preview to check which contacts are already saved.";
      }
    } catch {
      if (crmUiCurrent(scope)) {
        review.preview = null;
        leadsUi.notice = "CRM could not confirm this import. Refresh the preview to check which contacts are already saved.";
      }
    } finally {
      if (crmUiCurrent(scope)) {
        relationshipsUi.importBusy = false;
        repaint();
      }
    }
  });
  wireCrmMutations(el, repaint, scope);
}

function renderLegacyClientsRoute(el, rerender) {
  setRelationshipView("clients");
  renderRelationships(el, rerender);
}

function renderLegacyFollowUpRoute(el, rerender) {
  setRelationshipView("followups");
  renderRelationships(el, rerender);
}


/* ========================= SITE + STORE STUDIO ========================= */
export function baseSiteDraft(title = "New website", kind = "Website") {
  const cleanTitle = title.trim() || "New website";
  const isStore = kind === "Store";
  return {
    id: uid("site"),
    ws: currentWs(),
    title: `${cleanTitle} — ${isStore ? "store" : "website"}`,
    kind,
    status: "draft",
    sections: isStore
      ? ["Hero", "Products", "Offer", "Reviews", "Checkout"]
      : ["Hero", "Services", "Proof", "Offer", "Contact"],
    url: null,
    updated: new Date().toISOString(),
    design: {
      brand: cleanTitle,
      headline: isStore ? `Shop ${cleanTitle}` : `${cleanTitle} helps customers take the next step`,
      subhead: isStore ? "Products, proof, and checkout in one clean page." : "A simple page that explains the offer, builds trust, and gets the lead.",
      offer: isStore ? "Featured product or service bundle" : "Book a call, request a quote, or send a message.",
      cta: isStore ? "Shop now" : "Get started",
      theme: "neon",
      style: "premium local",
      existingUrl: "",
      storeEnabled: isStore,
      sourceKind: "",
      sourceRoot: "",
      sourceFiles: [],
    },
    catalog: [],
    store: {
      enabled: isStore,
      currency: "USD",
      checkoutMode: "test",
      paymentsConnected: false,
      cart: {},
      orders: [],
    },
  };
}

export function ensureSiteDesign(site) {
  if (!site) return null;
  const brand = (site.title || "New website").replace(/\s+—\s+(website|landing page|store)$/i, "");
  site.sections = Array.isArray(site.sections) && site.sections.length ? site.sections : ["Hero", "Services", "Proof", "Offer", "Contact"];
  site.design = {
    brand,
    headline: site.sections[0] && !/hero/i.test(site.sections[0]) ? site.sections[0] : `${brand} helps customers take the next step`,
    subhead: "A simple page that explains the offer, builds trust, and gets the lead.",
    offer: site.kind === "Store" ? "Featured product or service bundle" : "Book a call, request a quote, or send a message.",
    cta: site.kind === "Store" ? "Shop now" : "Get started",
    theme: "neon",
    style: "premium local",
    existingUrl: site.url || "",
    storeEnabled: site.kind === "Store",
    sourceKind: "",
    sourceRoot: "",
    sourceFiles: [],
    ...(site.design || {}),
  };
  return site.design;
}

export function ensureSiteStore(site) {
  if (!site) return null;
  site.catalog = Array.isArray(site.catalog) ? site.catalog : [];
  /* products carry a fulfillment type. Everything that existed before this
     field is physical — digital is opt-in and unlocks delivery details. */
  site.catalog.forEach((product) => {
    product.type = product.type === "digital" ? "digital" : "physical";
    product.delivery_url = typeof product.delivery_url === "string" ? product.delivery_url : "";
    product.delivery_note = typeof product.delivery_note === "string" ? product.delivery_note : "";
  });
  site.store = {
    enabled: site.kind === "Store" || !!site.design?.storeEnabled,
    currency: "USD",
    checkoutMode: "test",
    paymentsConnected: false,
    cart: {},
    orders: [],
    ...(site.store || {}),
  };
  site.store.cart = site.store.cart && typeof site.store.cart === "object" ? site.store.cart : {};
  site.store.orders = Array.isArray(site.store.orders) ? site.store.orders : [];
  return site.store;
}

const SECTION_LABELS = [
  ["how it works", "How it works"], ["testimonials", "Testimonials"], ["pricing", "Pricing"],
  ["services", "Services"], ["store", "Store"], ["products", "Products"], ["about", "About"],
  ["frequently asked questions", "FAQ"], ["faq", "FAQ"], ["contact", "Contact"],
  ["privacy", "Privacy"], ["refunds", "Refunds"], ["checkout", "Checkout"],
  ["reviews", "Reviews"], ["proof", "Proof"], ["booking", "Booking"], ["home", "Home"],
];

function requestedSections(prompt) {
  const groups = [];
  for (const match of String(prompt || "").matchAll(/\binclude\s+(.+?)(?=\.\s|$)/gi)) {
    const clause = match[1].toLowerCase();
    const hits = SECTION_LABELS
      .map(([needle, label]) => ({ label, index: clause.indexOf(needle) }))
      .filter((hit) => hit.index >= 0)
      .sort((a, b) => a.index - b.index)
      .map((hit) => hit.label)
      .filter((label, index, all) => all.indexOf(label) === index);
    if (hits.length >= 3) groups.push(hits);
  }
  return groups[0] || [];
}

export function extractStoreProducts(promptText) {
  const prompt = String(promptText || "");
  if (!/\b(?:store|shop|product|package|sprint|checkout|price|pricing)\b/i.test(prompt)) return [];
  const products = [];
  const pattern = /(?:\b(?:add|include)\b|[,;]|\band\b)\s*(?:and\s+)?(?:an?\s+)?([a-z0-9][a-z0-9&'+/ -]{1,70}?)\s+(?:for|at)?\s*\$(\d+(?:,\d{3})*(?:\.\d{1,2})?)(?!\d|,\d)(\s*(?:\/\s*mo(?:nth)?|per\s+month|monthly))?/gi;
  for (const match of prompt.matchAll(pattern)) {
    const name = match[1]
      .replace(/^(?:the|a|an|add|include)\s+/i, "")
      .replace(/\s+/g, " ")
      .trim();
    const price = Number(match[2].replace(/,/g, ""));
    if (!name || name.length > 64 || !Number.isFinite(price) || price < 0) continue;
    const cadence = match[3] ? "monthly" : "one_time";
    products.push({
      id: uid("prod"),
      name,
      price,
      cadence,
      desc: cadence === "monthly" ? "Ongoing support billed monthly." : "One-time setup and delivery.",
      visible: true,
    });
  }
  return products.filter((product, index, all) => all.findIndex((item) => item.name.toLowerCase() === product.name.toLowerCase()) === index);
}

function firstSentence(value) {
  return String(value || "").split(/[.!?]/)[0].trim();
}

/* one place for the "/ month" · "/ year" price suffix — the store now sells
   yearly plans (Termina Pro), so every price renderer shares this. */
export function cadenceSuffix(cadence) {
  return cadence === "monthly" ? " / month" : cadence === "yearly" ? " / year" : "";
}

/* ---------------- public site starters ----------------
   Real, ready-to-edit site presets the prompt flow can drop in whole. This
   studio is for PhantomForce first: the default starter is the public
   phantomforce.online site, with test checkout until payments are connected. */
export const SITE_TEMPLATES = {
  phantomforce: {
    id: "phantomforce",
    label: "PhantomForce public site",
    title: "PhantomForce — public site",
    kind: "Store",
    sections: ["Home", "Platform", "Media Lab", "Websites", "Analytics", "PhantomPlay", "Pricing", "Store", "FAQ", "Contact", "Privacy", "Refunds", "Checkout"],
    design: {
      brand: "PhantomForce",
      headline: "Run your business with a phantom workforce.",
      subhead: "Leads, content, websites, media, analytics, approvals, and delivery in one private command center.",
      offer: "Start free, then upgrade when PhantomForce is ready to run more of the business with you.",
      cta: "Start free",
      theme: "neon",
      style: "product",
      storeEnabled: true,
      existingUrl: "phantomforce.online",
      sourceKind: "phantomforce_public_source",
      sourceRoot: "/",
      sourceFiles: ["/index.html", "/void.css", "/void.js"],
    },
    copy: {
      platform: [
        "PhantomForce gives each business one operating layer: intake, memory, client work, approvals, automation, and delivery stay connected instead of scattered across tools.",
        "Every action is approval-gated where it matters. Phantom can draft, organize, review, and prepare work without silently publishing, charging, or changing anything risky.",
      ].join("\n"),
      "media lab": [
        "Generate images, videos, and voice assets from the same workspace where the campaign will be edited and published.",
        "Long-running media jobs move into Pending, finished assets land in Media Pool, and the editor keeps the customer creating instead of staring at a loading screen.",
      ].join("\n"),
      websites: [
        "Describe the site once, then keep refining the live draft from the same prompt-driven editor.",
        "PhantomForce keeps store products, checkout proof, public copy, and publishing approvals together so the site can keep improving without a second CMS.",
      ].join("\n"),
      analytics: [
        "Connect social and web channels once, then let PhantomForce summarize what is working, what changed, and where attention is leaking.",
        "The analytics view is built to become a combined command center, not a pile of disconnected platform screenshots.",
      ].join("\n"),
      phantomplay: [
        "PhantomPlay gives the team a real break without leaving the workspace. Built-in games save progress, work offline, and stay separate from business execution.",
        "The public site can show PhantomPlay as part of the product story while the app controls what modules each customer sees.",
      ].join("\n"),
      pricing: [
        "Free Plan — see what PhantomForce looks like before committing.",
        "Launch Sprint — hands-on setup for a serious first workspace.",
        "Operator Support — monthly help keeping the system sharp, connected, and improving.",
      ].join("\n"),
      faq: [
        "Can I try it first?",
        "Yes. The public site keeps the free plan visible so new customers can see the product before choosing a paid path.",
        "Does PhantomForce replace my team?",
        "No. It gives the business a smarter operating layer so people spend less time hunting, copying, waiting, and repeating.",
        "Can it publish or charge without approval?",
        "No. Risky actions stay approval-gated by design.",
        "Is this the same site editor used for phantomforce.online?",
        "Yes. Site Studio is anchored to the real phantomforce.online source files and uses the starter copy only as editable business context.",
      ].join("\n"),
    },
    products: [
      {
        name: "Free Plan",
        price: 0,
        cadence: "monthly",
        type: "digital",
        desc: "Explore PhantomForce with a lightweight workspace before choosing a paid plan.",
        delivery_url: "",
        delivery_note: "Account access is created in app.phantomforce.online after signup.",
      },
      {
        name: "Launch Sprint",
        price: 750,
        cadence: "one_time",
        type: "digital",
        desc: "Guided first setup for brand identity, workspace structure, modules, and launch-ready workflows.",
        delivery_url: "",
        delivery_note: "Delivery is scheduled after intake. PhantomForce support coordinates onboarding by email.",
      },
      {
        name: "Operator Support",
        price: 775,
        cadence: "monthly",
        type: "digital",
        desc: "Monthly support to keep automations, content, analytics, websites, and delivery improving.",
        delivery_url: "",
        delivery_note: "Support access is confirmed after checkout and handled through the customer workspace.",
      },
    ],
  },
};

export function applySiteTemplate(site, templateId) {
  const template = SITE_TEMPLATES[String(templateId || "").toLowerCase()];
  if (!site || !template) return false;
  site.title = template.title;
  site.kind = template.kind;
  site.sections = [...template.sections];
  site.design = { ...ensureSiteDesign(site), ...template.design };
  site.copy = { ...(template.copy || {}) };
  /* keep product ids stable across re-applies so carts don't orphan */
  const existing = new Map((site.catalog || []).map((product) => [String(product.name || "").toLowerCase(), product]));
  site.catalog = template.products.map((product) => ({
    id: existing.get(product.name.toLowerCase())?.id || uid("prod"),
    visible: true,
    ...product,
  }));
  ensureSiteStore(site);
  site.store.enabled = true;
  site.templateId = template.id;
  site.updated = new Date().toISOString();
  return true;
}

export function applyWebsitePrompt(site, promptText) {
  const prompt = String(promptText || "").trim();
  if (!site || !prompt) return "Tell Phantom what to change first.";
  let design = ensureSiteDesign(site);
  let siteStore = ensureSiteStore(site);
  const lower = prompt.toLowerCase();
  const quoted = prompt.match(/["“](.+?)["”]/)?.[1];
  /* "…headline to X and add a testimonials section" must not make the whole
     tail the headline. Cut the captured phrase at the point a *new* instruction
     starts, so only X survives. */
  const trimToClause = (value) => String(value || "")
    .split(/\s*(?:,|;)?\s*\b(?:and|then|also|plus)\b\s+(?=add|make|change|set|use|include|remove|delete|create|update|put|swap)/i)[0]
    .replace(/[.?!]\s*$/, "")
    .trim();
  const afterTo = trimToClause(prompt.match(/\b(?:to|as|called)\s+(.{3,120})$/i)?.[1]);
  let changed = "";

  /* store starters: naming a template ("sell termina", "use the termina
     starter") drops in the whole ready-to-sell page — real copy, pricing,
     digital products, honest test-mode checkout. */
  for (const template of Object.values(SITE_TEMPLATES)) {
    /* never re-apply over a site already built from this template — later
       prompts that merely mention it must edit, not clobber */
    if (site.templateId !== template.id && new RegExp(`\\b${template.id}\\b`, "i").test(prompt)) {
      applySiteTemplate(site, template.id);
      design = ensureSiteDesign(site);
      siteStore = ensureSiteStore(site);
      changed = `Applied the ${template.label} starter.`;
      const hasCustomInstructions = /\b(include|add|change|set|use|remove|create|update|with)\b/i.test(prompt);
      if (!hasCustomInstructions) {
        return `${changed} Hero, feature sections, pricing, FAQ, and ${template.products.length} digital products are wired for test checkout.`;
      }
      break;
    }
  }

  const sections = requestedSections(prompt);
  if (sections.length) {
    site.sections = sections;
    changed = `Built ${sections.length} requested sections.`;
  }

  const parsedProducts = extractStoreProducts(prompt);
  if (parsedProducts.length) {
    const existing = new Map(site.catalog.map((product) => [String(product.name || "").toLowerCase(), product]));
    parsedProducts.forEach((product) => existing.set(product.name.toLowerCase(), { ...existing.get(product.name.toLowerCase()), ...product }));
    site.catalog = [...existing.values()];
    site.kind = "Store";
    design.storeEnabled = true;
    siteStore.enabled = true;
    changed = `${changed ? `${changed} ` : ""}Added ${parsedProducts.length} real product${parsedProducts.length === 1 ? "" : "s"}.`;
  }

  if (/store|shop|checkout|cart|product/.test(lower)) {
    site.kind = "Store";
    design.storeEnabled = true;
    siteStore.enabled = true;
    if (!site.sections.some((section) => /^(store|products)$/i.test(section))) site.sections.push("Products");
    if (!site.sections.some((section) => /^checkout$/i.test(section))) site.sections.push("Checkout");
    changed = `${changed ? `${changed} ` : ""}Enabled the store and checkout.`;
  }
  if (/landing|website|site|page/.test(lower) && !/store|shop/.test(lower)) {
    site.kind = /landing/.test(lower) ? "Landing page" : "Website";
    changed = /landing/.test(lower) ? "Set this up as a landing page." : "Set this up as a website.";
  }
  if (/existing|link|connect|current site|my site/.test(lower)) {
    const url = prompt.match(/https?:\/\/\S+|[a-z0-9-]+\.[a-z]{2,}(?:\/\S*)?/i)?.[0];
    if (url) {
      const safeUrl = /^https?:\/\//i.test(url) ? url : `https://${url}`;
      site.url = safeUrl;
      design.existingUrl = safeUrl;
      changed = "Saved the existing site URL for redesign planning. Import is not running yet.";
    }
  }
  if (/headline|title|main line/.test(lower)) {
    design.headline = quoted || afterTo || firstSentence(prompt.replace(/change|make|set|headline|title|main line/gi, ""));
    changed = "Changed the main headline.";
  } else if (/more premium|luxury|high end|expensive/.test(lower)) {
    design.style = "premium";
    design.headline = design.headline.replace(/\.$/, "");
    design.subhead = "Sharper proof, cleaner sections, and a stronger offer for serious buyers.";
    changed = "Made the page feel more premium.";
  } else if (/simple|clean|less words|shorter/.test(lower)) {
    design.style = "simple";
    design.subhead = "Clear offer. Clear proof. Easy next step.";
    changed = "Simplified the copy.";
  } else if (/sports|team|coach|trainer/.test(lower)) {
    design.style = "sports";
    design.subhead = "Built for signups, schedules, highlights, and parent-friendly updates.";
    changed = "Shifted the site toward sports/team use.";
  }
  if (/green|neon/.test(lower)) { design.theme = "neon"; changed = changed || "Changed the color to neon green."; }
  if (/blue/.test(lower)) { design.theme = "blue"; changed = changed || "Changed the color to blue."; }
  if (/gold|yellow/.test(lower)) { design.theme = "gold"; changed = changed || "Changed the color to gold."; }
  if (/red/.test(lower)) { design.theme = "red"; changed = changed || "Changed the color to red."; }
  if (/purple/.test(lower)) { design.theme = "purple"; changed = changed || "Changed the color to purple."; }
  if (/cta|button|call to action/.test(lower)) {
    const explicitButton = prompt.match(/\b(?:button|cta|call to action)\s+(?:text\s+|label\s+|says\s+)?(?:to\s+|as\s+|called\s+)?["“]?([^"”.,;]{2,50})/i)?.[1]?.trim();
    design.cta = quoted || explicitButton || (/book|booking/.test(lower) ? "Book a call" : /buy|shop/.test(lower) ? "Shop now" : "Get started");
    changed = "Updated the button.";
  }
  if (/offer|deal/.test(lower) && !parsedProducts.length) {
    design.offer = quoted || afterTo || firstSentence(prompt.replace(/offer|deal|package|make|set/gi, ""));
    changed = "Updated the offer.";
  }
  /* "add a testimonials section" matched none of the old patterns (they only
     covered "add section" / "add a section" / "section for"), so the request was
     silently dropped while the reply still reported success. */
  const namedSection = prompt.match(/\badd\s+(?:an?\s+)?([a-z0-9][a-z0-9 &/-]{1,40}?)\s+section\b/i)?.[1]?.trim();
  if (namedSection || /add section|section for|add a section/.test(lower)) {
    const section = namedSection || quoted || afterTo || prompt.replace(/add( a)? section( for)?/i, "").trim();
    const label = title(String(section || "").trim()).slice(0, 48);
    if (label && !site.sections.some((existing) => existing.toLowerCase() === label.toLowerCase())) {
      site.sections.push(label);
      changed = changed ? `${changed} Added ${label} section.` : `Added ${label} section.`;
    }
  }
  if (/remove checkout|no checkout|hide checkout/.test(lower)) {
    design.storeEnabled = false;
    siteStore.enabled = false;
    site.sections = site.sections.filter((x) => !/checkout/i.test(x));
    changed = "Removed checkout from the preview.";
  }
  if (/phantomforce/i.test(prompt)) {
    design.brand = "PhantomForce";
    design.headline = /headline|title|main line/i.test(prompt) ? design.headline : "Run your business with a phantom workforce.";
    design.subhead = /subhead|subtitle/i.test(prompt)
      ? design.subhead
      : "Leads, content, websites, media, approvals, and operations in one private command center.";
    design.offer = parsedProducts.length ? "Choose the setup sprint that matches your business." : design.offer;
  }
  site.updated = new Date().toISOString();
  return changed || "I did not catch a site change yet. Try headline, store, color, premium, booking, product, or existing URL.";
}

export function renderWebsitePreview(site, products, opts = {}) {
  const design = ensureSiteDesign(site);
  const siteStore = ensureSiteStore(site);
  const theme = design.theme || "neon";
  const showProducts = design.storeEnabled || site.kind === "Store";
  const sections = site.sections.slice(0, 12);
  const listedProducts = products.filter((product) => product.visible !== false).slice(0, 12);
  const gallery = Array.isArray(site.gallery) ? site.gallery.slice(0, 6) : [];
  /* selectable: the editor passes selected (index) so a clicked section
     highlights and gets its own toolbar — plain preview callers omit it and
     get inert chips, exactly as before */
  const selectable = Number.isInteger(opts.selected);
  /* the badge counts only items that are still purchasable — quantities left
     behind by deleted/hidden products used to inflate it */
  const cartSource = opts.cart || siteStore.cart || {};
  const cartBadge = listedProducts.reduce((sum, product) => sum + Math.max(0, Number(cartSource[product.id] || 0)), 0);
  /* section copy: templates (and future prompt work) fill site.copy keyed by
     lowercased section name — render it as real page content, not chips */
  const copyBlocks = sections
    .map((section) => ({ section, text: site.copy?.[section.toLowerCase()] }))
    .filter((entry) => typeof entry.text === "string" && entry.text.trim());
  return `
    <div class="site-live-preview theme-${esc(theme)}">
      <div class="site-browser-bar"><span></span><span></span><span></span><b>${esc(design.existingUrl || `${design.brand.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.com`)}</b><small>Editable preview</small>${showProducts ? `<button type="button" class="site-cart-button" data-ss-cart-open>Cart <b>${cartBadge}</b></button>` : ""}</div>
      <div class="site-preview-hero ${design.heroImage ? "has-media" : ""}">
        <div>
          <p>${esc(design.brand)}</p>
          <h3>${esc(design.headline)}</h3>
          <span>${esc(design.subhead)}</span>
          <button type="button">${esc(design.cta)}</button>
        </div>
        ${design.heroImage
          ? `<div class="site-preview-media"><img src="${esc(design.heroImage)}" alt=""/></div>`
          : `<div class="site-preview-orb" aria-hidden="true"><i></i></div>`}
      </div>
      <div class="site-preview-sections">
        ${sections.map((section, index) => selectable
          ? `<button type="button" class="site-preview-section ${opts.selected === index ? "is-selected" : ""}" data-ss-sec="${index}">${esc(section)}</button>`
          : `<span>${esc(section)}</span>`).join("")}
      </div>
      ${copyBlocks.length ? `
      <div class="ss-copy-blocks">
        ${copyBlocks.map(({ section, text }) => `
          <section class="ss-copy-block">
            <h4>${esc(section)}</h4>
            ${String(text).split(/\n+/).map((line) => `<p>${esc(line)}</p>`).join("")}
          </section>`).join("")}
      </div>` : ""}
      ${gallery.length ? `
        <div class="site-preview-gallery">
          ${gallery.map((g) => g.type === "video"
            ? `<video src="${esc(g.url)}" muted loop></video>`
            : `<img src="${esc(g.url)}" alt="${esc(g.title || "")}"/>`).join("")}
        </div>` : ""}
      ${showProducts ? `
        <div class="site-preview-products">
          ${listedProducts.length ? listedProducts.map((p) => `
            <article>
              ${p.imageUrl ? `<div class="site-preview-product-media"><img src="${esc(p.imageUrl)}" alt=""/></div>` : ""}
              <b>${esc(p.name)}</b>
              <em>${fmtMoney(p.price)}${cadenceSuffix(p.cadence)}</em>
              ${p.type === "digital" ? `<i class="ss-digital-tag">Digital download · no shipping</i>` : ""}
              <small>${esc(p.desc || "Ready for your details.")}</small>
              ${opts.interactive ? `<button type="button" data-ss-cart-add="${esc(p.id)}">Add to cart</button>` : ""}
            </article>`).join("") : `<div class="site-preview-products-empty"><b>Your store is ready for products.</b><span>Add the first item in the Store editor.</span></div>`}
        </div>` : `
        <div class="site-preview-offer"><b>${esc(design.offer)}</b><span>${esc(design.cta)}</span></div>`}
    </div>`;
}

/* ============================== PROTECT ============================== */
function renderProtect(el, rerender) {
  const secs = visible(store.state.security);
  el.innerHTML = `
    <div class="ws-toolbar"><p class="ws-note">Defensive posture only: monthly scan proofs, rotation reminders, breach checks on password change or reset. No secrets are stored or shown here.</p></div>
    <div class="card-grid">
      ${secs.map((s) => `
        <article class="record">
          <div class="record-top">${wsTag(s.ws)}<h4>${esc(wsName(s.ws))} posture ${chip(s.posture === "clean" ? "approved" : "pending")}</h4></div>
          ${kv("Last scan", `${fmtDate(s.lastScan)} · proof <code>${esc(s.proofId)}</code>`)}
          ${kv("Next scan", `${fmtDate(s.nextScan)} (in ${daysUntil(s.nextScan)} days — autonomous monthly cadence)`)}
          ${kv("Accounts tracked", `${s.accounts}`)}
          ${kv("Password rotation", `${daysUntil(s.rotationDue) <= 30 ? "⚠ " : ""}window closes ${fmtDate(s.rotationDue)} — rotate every 180 days, unique per account`)}
          ${kv("Phishing risk", esc(s.phishing))}
          ${kv("Breach check", esc(s.breachCheck))}
          <ul class="record-list">
            ${s.findings.map((f) => `<li class="finding-${f.level}">${f.level === "warn" ? "⚠" : "✓"} ${esc(f.text)}</li>`).join("")}
          </ul>
          <div class="record-actions">
            ${isAdmin() ? `<button class="btn" data-act="remind" data-id="${s.id}">Prepare rotation reminder</button>` : ""}
            <button class="btn btn-quiet" data-act="summary" data-id="${s.id}">Copy safe summary</button>
          </div>
        </article>`).join("")}
    </div>`;
  bindActions(el, {
    remind: (id) => {
      const s = visible(store.state.security).find((x) => x.id === id);
      pushActivity("Security Watch", `prepared a password-rotation reminder for ${wsName(s.ws)} (due ${fmtDate(s.rotationDue)}).`, s.ws);
      store.save(); rerender();
    },
    summary: (id, btn) => {
      const s = visible(store.state.security).find((x) => x.id === id);
      copyText(btn, `Security summary — ${wsName(s.ws)}\nPosture: ${s.posture}. Last scan ${fmtDate(s.lastScan)} (proof ${s.proofId}); next scan ${fmtDate(s.nextScan)}. ${s.findings.filter((f) => f.level === "warn").length || "No"} item(s) need attention.`);
    },
  });
}

function auditOrganizationName(orgId) {
  const membership = (session?.get?.()?.memberships || []).find((item) => item.orgId === orgId || item.id === orgId);
  return membership?.orgName || membership?.name || "Active organization";
}

function auditActionLabel(value) {
  return String(value || "Activity recorded")
    .replace(/[._-]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

async function loadAuditEvents(rerender, force = false) {
  const orgId = activeOrgId();
  if (!orgId || auditUi.state === "loading") return;
  if (!force && auditUi.orgId === orgId && ["ready", "empty"].includes(auditUi.state)) return;
  auditUi.orgId = orgId;
  auditUi.state = "loading";
  auditUi.error = "";
  rerender();
  const result = await fetchOrgAuditEvents();
  if (auditUi.orgId !== orgId) return;
  if (!result.ok) {
    auditUi.state = result.status === 401 || result.status === 403 ? "restricted" : "error";
    auditUi.error = result.error || "Audit history is unavailable.";
    auditUi.events = [];
  } else {
    auditUi.events = result.events;
    auditUi.state = result.events.length ? "ready" : "empty";
    auditUi.refreshedAt = new Date().toISOString();
  }
  rerender();
}

function downloadRedactedAudit(events, orgId) {
  const safe = events.map((event) => ({
    receiptId: event.id,
    action: event.eventType,
    actor: event.actor,
    targetType: event.targetType,
    targetId: event.targetId,
    occurredAt: event.createdAt,
  }));
  const blob = new Blob([JSON.stringify({ organizationId: orgId, exportedAt: new Date().toISOString(), receipts: safe }, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `phantomforce-audit-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

function renderOrganizationAuditLog(el, rerender) {
  const orgId = activeOrgId();
  if (!isDatabaseSession()) {
    el.innerHTML = `<div class="audit-state" role="status"><b>Secure account required</b><p>Organization audit receipts are available after you sign in to an organization account. No activity total is shown while that evidence source is unavailable.</p></div>`;
    return;
  }
  if (!orgId) {
    el.innerHTML = `<div class="audit-state" role="status"><b>No organization selected</b><p>Choose an organization to load its isolated receipt history.</p></div>`;
    return;
  }
  if (!canManageActiveOrg()) {
    el.innerHTML = `<div class="audit-state is-restricted" role="status"><b>Owner or admin access required</b><p>This receipt history is protected by the organization role boundary.</p></div>`;
    return;
  }
  if (auditUi.orgId !== orgId) {
    auditUi.orgId = orgId;
    auditUi.state = "idle";
    auditUi.events = [];
    auditUi.error = "";
  }
  if (auditUi.state === "idle") {
    el.innerHTML = `<div class="audit-state is-loading" role="status" aria-live="polite"><b>Loading verified receipts…</b><p>Checking ${esc(auditOrganizationName(orgId))}. No result count will appear until the server answers.</p></div>`;
    void loadAuditEvents(rerender);
    return;
  }
  if (auditUi.state === "loading") {
    el.innerHTML = `<div class="audit-state is-loading" role="status" aria-live="polite"><b>Loading verified receipts…</b><p>Checking ${esc(auditOrganizationName(orgId))}. No result count will appear until the server answers.</p></div>`;
    return;
  }
  if (auditUi.state === "restricted") {
    el.innerHTML = `<div class="audit-state is-restricted" role="alert"><b>Receipt history is restricted</b><p>Your current server session cannot read this organization's audit history.</p><button class="btn" type="button" data-act="audit-refresh">Try again</button></div>`;
    bindActions(el, { "audit-refresh": () => void loadAuditEvents(rerender, true) });
    return;
  }
  if (auditUi.state === "error") {
    el.innerHTML = `<div class="audit-state is-error" role="alert"><b>Receipt history could not be verified</b><p>${esc(auditUi.error)}</p><button class="btn" type="button" data-act="audit-refresh">Retry</button></div>`;
    bindActions(el, { "audit-refresh": () => void loadAuditEvents(rerender, true) });
    return;
  }
  const query = auditUi.query.trim().toLowerCase();
  const shown = auditUi.events.filter((event) => !query || [event.eventType, event.actor, event.targetType, event.targetId]
    .some((value) => String(value || "").toLowerCase().includes(query)));
  el.innerHTML = `
    <div class="audit-hero">
      <div><p class="audit-eyebrow">VERIFIED ORGANIZATION EVIDENCE</p><h3>${esc(auditOrganizationName(orgId))}</h3><p>Server-owned, organization-scoped receipts. Sensitive payload fields are never displayed or exported here.</p></div>
      <div class="audit-proof"><b>${auditUi.events.length}</b><span>verified receipt${auditUi.events.length === 1 ? "" : "s"}</span><small>${auditUi.refreshedAt ? `Refreshed ${esc(ago(auditUi.refreshedAt))}` : "Freshness unavailable"}</small></div>
    </div>
    <div class="audit-toolbar">
      <label><span>Find a receipt</span><input type="search" value="${esc(auditUi.query)}" placeholder="Action, actor, or target" data-audit-query /></label>
      <div><button class="btn btn-quiet" type="button" data-act="audit-refresh">Refresh</button><button class="btn" type="button" data-act="audit-export" ${auditUi.events.length ? "" : "disabled"}>Export redacted log</button></div>
    </div>
    ${auditUi.state === "empty"
      ? `<div class="audit-state" role="status"><b>No receipts recorded yet</b><p>The server is available and returned a verified empty history for this organization.</p></div>`
      : shown.length
        ? `<div class="audit-list" role="list">${shown.map((event) => `<article class="audit-event" role="listitem"><i aria-hidden="true"></i><div><div class="audit-event-top"><h4>${esc(auditActionLabel(event.eventType))}</h4><time datetime="${esc(event.createdAt)}">${esc(fmtDateTime(event.createdAt))}</time></div><p><b>${esc(event.actor || "System")}</b> acted on ${esc(event.targetType || "record")} <code>${esc(event.targetId || "—")}</code>.</p><small>Receipt ${esc(event.id)}</small></div></article>`).join("")}</div>`
        : `<div class="audit-state" role="status"><b>No matching receipts</b><p>Clear the search to return to the verified organization history.</p></div>`}`;
  const queryInput = el.querySelector("[data-audit-query]");
  queryInput?.addEventListener("input", () => { auditUi.query = queryInput.value; rerender(); });
  bindActions(el, {
    "audit-refresh": () => void loadAuditEvents(rerender, true),
    "audit-export": () => downloadRedactedAudit(auditUi.events, orgId),
  });
}

function riskAcknowledged(id) {
  return visible(store.state.riskAcknowledgements).some((item) => item.id === id);
}

function buildRiskRecords() {
  const records = [];
  visible(store.state.security).forEach((security) => {
    (security.findings || []).filter((finding) => finding.level === "warn").forEach((finding, index) => records.push({
      id: `security:${security.id}:${index}`, ws: security.ws, severity: "high", category: "Security", title: finding.text,
      detail: `Posture ${security.posture || "unknown"}; next verified scan ${security.nextScan ? fmtDate(security.nextScan) : "not scheduled"}.`, owner: "Automation Control", open: "automation",
    }));
    if (security.rotationDue && daysUntil(security.rotationDue) <= 30) records.push({
      id: `rotation:${security.id}`, ws: security.ws, severity: daysUntil(security.rotationDue) < 0 ? "critical" : "high", category: "Security", title: "Credential rotation window needs attention",
      detail: `Window ${daysUntil(security.rotationDue) < 0 ? "closed" : `closes in ${daysUntil(security.rotationDue)} days`}. Credentials are never displayed here.`, owner: "Account owner", open: "automation",
    });
  });
  visible(store.state.approvals).filter((approval) => approval.status === "pending").forEach((approval) => {
    const ageHours = Math.max(0, (Date.now() - new Date(approval.at || approval.createdAt || Date.now()).getTime()) / 3600000);
    records.push({ id: `approval:${approval.id}`, ws: approval.ws, severity: ageHours >= 24 ? "high" : "medium", category: "Decision", title: approval.title, detail: `${Math.floor(ageHours)}h waiting. ${approval.detail || "Owner decision required."}`, owner: "Business owner", open: "automation" });
  });
  visible(store.state.leads).filter((lead) => ["new", "follow-up"].includes(lead.status) && lead.due && daysUntil(lead.due) < -2).forEach((lead) => records.push({
    id: `followup:${lead.id}`, ws: lead.ws, severity: "medium", category: "Pipeline", title: `Follow-up overdue: ${lead.name || lead.company}`, detail: `${dueLabel(lead)}. ${lead.next || "No next step recorded."}`, owner: lead.owner || "Follow-up Desk", open: "followup",
  }));
  visible(store.state.bookings).filter((booking) => booking.status !== "confirmed" && new Date(booking.when).getTime() < Date.now()).forEach((booking) => records.push({
    id: `booking:${booking.id}`, ws: booking.ws, severity: "high", category: "Bookings", title: `Unconfirmed booking is in the past: ${booking.client}`, detail: `${fmtDateTime(booking.when)} · ${booking.location || "location missing"}`, owner: "Booking Coordinator", open: "bookings",
  }));
  visible(store.state.agents).filter((agent) => ["failed", "blocked", "offline"].includes(agent.status)).forEach((agent) => records.push({
    id: `agent:${agent.id}`, ws: agent.ws || currentWs(), severity: agent.status === "failed" ? "high" : "medium", category: "Runtime", title: `${agent.name || "Worker"} is ${agent.status}`, detail: agent.error || agent.note || "Inspect the run before retrying.", owner: "Workforce", open: "runtime",
  }));
  const rank = { critical: 0, high: 1, medium: 2, low: 3 };
  return records.sort((left, right) => rank[left.severity] - rank[right.severity]);
}

export function getAutomationRiskSummary() {
  const all = buildRiskRecords().filter((record) => record.category !== "Decision");
  const active = all.filter((record) => !riskAcknowledged(record.id));
  return {
    total: all.length,
    open: active.length,
    critical: active.filter((record) => record.severity === "critical").length,
    high: active.filter((record) => record.severity === "high").length,
    acknowledged: all.length - active.length,
  };
}

export function renderRiskWatch(el, rerender) {
  const all = buildRiskRecords().filter((record) => record.category !== "Decision");
  const active = all.filter((record) => !riskAcknowledged(record.id));
  const acknowledged = all.filter((record) => riskAcknowledged(record.id));
  el.innerHTML = `
    <section class="ops-summary" aria-label="Automation exception status">
      <article class="is-critical"><span>Critical</span><b>${active.filter((item) => item.severity === "critical").length}</b><i>immediate owner attention</i></article>
      <article><span>High</span><b>${active.filter((item) => item.severity === "high").length}</b><i>action before routine work</i></article>
      <article><span>Open signals</span><b>${active.length}</b><i>${acknowledged.length} acknowledged</i></article>
    </section>
    <div class="ws-toolbar"><p class="ws-note">Automation exceptions collect real recorded issues across decisions, pipeline, bookings, security, and runtime. Acknowledging keeps the evidence and records who handled it.</p></div>
    <div class="ops-risk-list">
      ${active.map((record) => `<article class="ops-risk ops-risk-${record.severity}">
        <div><span>${esc(record.severity)} · ${esc(record.category)}</span><h4>${esc(record.title)}</h4><p>${esc(record.detail)}</p><i>Owner: ${esc(record.owner)} · workspace ${esc(record.ws)}</i></div>
        <div class="record-actions"><button class="btn btn-primary" data-act="remediate-risk" data-id="${esc(record.id)}">Create remediation</button><button class="btn" data-act="ack-risk" data-id="${esc(record.id)}">Acknowledge</button></div>
      </article>`).join("") || productStateHtml("empty", { title: "No open exceptions", detail: "PhantomBot found no recorded automation exceptions in this workspace." })}
    </div>
    ${acknowledged.length ? `<h3 class="ws-subhead">Acknowledged signals</h3><div class="ops-timeline">${acknowledged.map((record) => `<article><span>${esc(record.category)}</span><b>${esc(record.title)}</b><i>acknowledged</i></article>`).join("")}</div>` : ""}`;
  const find = (id) => all.find((record) => record.id === id);
  bindActions(el, {
    "ack-risk": (id) => {
      const record = find(id); if (!record || riskAcknowledged(id)) return;
      store.state.riskAcknowledgements.unshift({ id, ws: record.ws, title: record.title, at: new Date().toISOString(), actor: session.get()?.name || "Operator" });
      pushActivity("Automation Control", `acknowledged ${record.severity} exception: ${record.title}.`, record.ws);
      store.save(); rerender();
    },
    "remediate-risk": (id) => {
      const record = find(id); if (!record) return;
      const existing = visible(store.state.tasks).some((task) => task.riskId === id && task.status !== "done");
      if (!existing) store.state.tasks.unshift({ id: uid("task"), ws: record.ws, riskId: id, title: `Remediate: ${record.title}`, detail: record.detail, status: "new", priority: ["critical", "high"].includes(record.severity) ? "high" : "normal", source: "Automation Control", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      pushActivity("Automation Control", `created remediation work for ${record.title}.`, record.ws);
      store.save(); rerender();
    },
  });
}

function notificationRecords() {
  const records = [];
  visible(store.state.approvals).filter((item) => item.status === "pending").forEach((item) => records.push({ id: `approval:${item.id}`, ws: item.ws, tone: "decision", title: item.title, detail: item.detail || "Owner decision required.", at: item.at, open: "automation" }));
  buildRiskRecords().filter((item) => item.category !== "Decision" && !riskAcknowledged(item.id)).forEach((item) => records.push({ id: `risk:${item.id}`, ws: item.ws, tone: item.severity, title: item.title, detail: item.detail, at: new Date().toISOString(), open: "automation" }));
  visible(store.state.leads).filter((item) => ["new", "follow-up"].includes(item.status) && item.due && daysUntil(item.due) <= 0).forEach((item) => records.push({ id: `lead:${item.id}:${String(item.due).slice(0, 10)}`, ws: item.ws, tone: "follow-up", title: `${item.name || item.company} needs follow-up`, detail: `${dueLabel(item)} · ${item.next || "Next step not set"}`, at: item.due, open: "followup" }));
  visible(store.state.bookings).filter((item) => item.status !== "confirmed" && new Date(item.when).getTime() >= Date.now() && new Date(item.when).getTime() <= Date.now() + 2 * 86400000).forEach((item) => records.push({ id: `booking:${item.id}`, ws: item.ws, tone: "booking", title: `Upcoming booking draft: ${item.client}`, detail: fmtDateTime(item.when), at: item.when, open: "bookings" }));
  return records.sort((a, b) => new Date(b.at || 0) - new Date(a.at || 0));
}

function notificationRead(id) {
  return visible(store.state.notificationReads).some((item) => item.id === id);
}

function renderNotifications(el, rerender) {
  const records = notificationRecords();
  const unread = records.filter((item) => !notificationRead(item.id));
  el.innerHTML = `
    <div class="ws-toolbar"><p class="ws-note">Durable operator inbox for decisions and exceptions. Marking an item read never changes the underlying business record.</p>${unread.length ? `<button class="btn" data-act="read-all">Mark all read</button>` : ""}</div>
    <section class="ops-summary ops-summary-compact"><article><span>Unread</span><b>${unread.length}</b><i>needs review</i></article><article><span>Total active</span><b>${records.length}</b><i>derived from live records</i></article></section>
    <div class="ops-timeline ops-notifications">
      ${records.map((item) => `<article class="${notificationRead(item.id) ? "is-read" : ""}"><span>${esc(item.tone)}</span><b>${esc(item.title)}</b><p>${esc(item.detail)}</p><i>${item.at ? fmtDateTime(item.at) : "now"}</i>${notificationRead(item.id) ? "" : `<button class="btn btn-quiet" data-act="read-notification" data-id="${esc(item.id)}">Mark read</button>`}</article>`).join("") || productStateHtml("empty", { title: "Inbox is clear", detail: "New approvals, risks, due follow-ups, and booking exceptions will appear here." })}
    </div>`;
  const markRead = (item) => {
    if (!item || notificationRead(item.id)) return;
    store.state.notificationReads.unshift({ id: item.id, ws: item.ws, readAt: new Date().toISOString(), actor: session.get()?.name || "Operator" });
  };
  bindActions(el, {
    "read-notification": (id) => { markRead(records.find((item) => item.id === id)); store.save(); rerender(); },
    "read-all": () => { unread.forEach(markRead); store.save(); rerender(); },
  });
}

function renderAuditLog(el, rerender) {
  hydrateWorkspaceApprovalRecords(rerender);
  hydrateServerRunRecords(rerender);
  const q = operatorUi.auditQuery.trim().toLowerCase();
  const localEvents = visible(store.state.activity).map((item) => ({ id: item.id, source: "Operator activity", actor: item.who, summary: item.text, at: item.at, ws: item.ws }));
  const serverEvents = (approvalUi.serverAudit || []).map((item) => ({ id: item.id, source: "Protected approval audit", actor: item.actor, summary: item.summary, at: item.createdAt, ws: item.tenantId }));
  const runEvents = (approvalUi.serverRuns || []).map((run) => ({ id: `run:${run.id}`, source: "Agent execution", actor: run.requested_by, summary: `${run.title}: ${run.state}${run.receipt?.actual_effect ? ` · ${run.receipt.actual_effect}` : run.error ? ` · ${run.error}` : ""}`, at: run.updated_at, ws: run.organization_id }));
  let events = visible([...serverEvents, ...runEvents, ...localEvents]).sort((a, b) => new Date(b.at || 0) - new Date(a.at || 0));
  if (q) events = events.filter((item) => `${item.source} ${item.actor} ${item.summary} ${item.ws}`.toLowerCase().includes(q));
  el.innerHTML = `
    <div class="ws-toolbar"><p class="ws-note">Server-backed approval entries carry the tenant document checksum and cannot be rewritten through this screen. Local activity is clearly labeled as browser evidence.</p><input class="crm-search" data-audit-query value="${esc(operatorUi.auditQuery)}" placeholder="Search actor, action, workspace..." /></div>
    <div class="ops-timeline ops-audit">
      ${events.map((item) => `<article><span>${esc(item.source)}</span><b>${esc(item.summary)}</b><p>Actor: ${esc(item.actor || "System")} · workspace ${esc(item.ws || "unknown")}</p><i>${item.at ? fmtDateTime(item.at) : "time unavailable"} · ${esc(item.id)}</i></article>`).join("") || productStateHtml("empty", { title: "No audit events in this view", detail: "Events appear after the first recorded operator or approval action." })}
    </div>`;
  el.querySelector("[data-audit-query]")?.addEventListener("input", (event) => { operatorUi.auditQuery = event.currentTarget.value; rerender(); });
}

function renderRuntime(el, rerender) {
  const scope=ensureWorkerRuntimeScope(),current=()=>scope===workerRuntimeScope()&&scope===workerRuntime.scope&&el.isConnected;
  const status = workerRuntime.state;
  const workforce = status==="ready"?workerRuntime.workforce:null;
  const tools = store.state.toolSpine || [];
  const workers=Array.isArray(workforce?.workers)?workforce.workers:[];
  const count=workers.length;
  el.innerHTML = `
    <section class="ops-summary" aria-label="Runtime health">
      <article><span>Worker status source</span><b>${status === "ready" ? "Available" : status === "error" ? "Unavailable" : "Checking"}</b><i>${status === "error" ? esc(workerRuntime.error) : "authenticated read-only status"}</i></article>
      <article><span>Worker entries</span><b>${workforce ? count : "Unknown"}</b><i>${workforce ? "server-reported definitions and states" : "no current verified response"}</i></article>
      <article><span>Last status check</span><b>${workforce&&workerRuntime.checkedAt ? esc(ago(workerRuntime.checkedAt)) : "Not verified"}</b><i>status response, not an execution receipt</i></article>
    </section>
    <div class="ws-toolbar"><p class="ws-note">Business health and system health stay separate. A returned worker state describes the server snapshot; it does not prove a running process or completed work.</p><button class="btn" data-act="refresh-runtime" ${status==="loading"?"disabled":""}>${status==="error"?"Retry status":"Refresh status"}</button></div>
    ${workforce?`<section class="ops-runtime-observed" aria-label="Server worker snapshot"><h3>Server worker snapshot</h3>${workers.length?`<div class="card-grid">${workers.map(worker=>`<article class="record"><div class="record-top"><h4>${esc(worker.name||"Worker entry")}</h4><span class="chip">Reported: ${esc(worker.state||"Unknown")}</span></div><p class="record-notes">${esc(worker.role||"")}</p><p class="record-sub">${esc(worker.metric_source||worker.data_source||"Server status only; no execution receipt shown.")}</p></article>`).join("")}</div>`:'<p class="ws-note">The current source returned no worker entries.</p>'}</section>`:""}
    <h3>Workspace capabilities</h3>
    <p class="ws-note">These are product capability definitions. Their presence does not verify installation, credentials, a connected service or active execution.</p>
    <div class="card-grid ops-runtime-grid">
      <article class="record"><div class="record-top"><h4>This device</h4><span class="chip">Browser open</span></div>${kv("Browser", esc(navigator.userAgentData?.brands?.map((item) => item.brand).join(", ") || navigator.userAgent.split(" ").at(-1) || "Browser"))}${kv("Platform", esc(navigator.userAgentData?.platform || navigator.platform || "Unknown"))}${kv("Network hint", navigator.onLine ? "Online · browser only" : "Offline · browser only")}</article>
      ${tools.map((tool) => `<article class="record"><div class="record-top"><h4>${esc(tool.name)}</h4><span class="chip">Defined</span></div><p class="record-notes">${esc(tool.role)}</p><p class="record-sub">${tool.visibleToClients ? "customer-visible capability" : "admin-only capability"}</p></article>`).join("")}
    </div>`;
  const refresh=()=>loadWorkerRuntime().finally(()=>{if(current())rerender();});
  bindActions(el, { "refresh-runtime": () => { if(!current())return;invalidateWorkerRuntime();refresh();rerender(); } });
  if (workerRuntime.state === "idle") refresh();
}

/* =============================== MONEY =============================== */
const moneySigned = (value) => value < 0 ? `-${fmtMoney(Math.abs(value))}` : fmtMoney(value);
const financeCategoryOptions = (selected = "Uncategorized") =>
  FINANCE_CATEGORIES.map((category) => `<option value="${esc(category)}" ${category === selected ? "selected" : ""}>${esc(category)}</option>`).join("");
const todayInput = () => new Date().toISOString().slice(0, 10);
function financeDate(value) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? todayInput() : d.toISOString().slice(0, 10);
}
function parseCurrency(value) {
  const cleaned = String(value || "").replace(/[$,\s]/g, "").replace(/^\((.*)\)$/, "-$1");
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}
function parseCsvLine(line) {
  const cells = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"' && line[i + 1] === '"') { cell += '"'; i += 1; continue; }
    if (ch === '"') { quoted = !quoted; continue; }
    if (ch === "," && !quoted) { cells.push(cell.trim()); cell = ""; continue; }
    cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}
function parseFinanceCsv(text, ws) {
  const lines = String(text || "").split(/\r?\n/).filter((line) => line.trim());
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, ""));
  const idx = (...names) => headers.findIndex((h) => names.some((name) => h === name || h.includes(name)));
  const dateIdx = idx("date", "posted", "transactiondate");
  const descIdx = idx("description", "merchant", "name", "memo", "details");
  const amountIdx = idx("amount");
  const creditIdx = idx("credit", "deposit");
  const debitIdx = idx("debit", "withdrawal", "charge");
  const categoryIdx = idx("category", "type");
  const accountIdx = idx("account", "card");
  const currencyIdx = idx("currency");
  return lines.slice(1).map((line) => {
    const cells = parseCsvLine(line);
    let amount = amountIdx >= 0 ? parseCurrency(cells[amountIdx]) : 0;
    if (!amount && (creditIdx >= 0 || debitIdx >= 0)) amount = parseCurrency(cells[creditIdx]) - parseCurrency(cells[debitIdx]);
    const description = cells[descIdx] || "Imported transaction";
    const account = cells[accountIdx] || "CSV import";
    const currency = (cells[currencyIdx] || "USD").toUpperCase();
    if (!/^[A-Z]{3}$/u.test(currency)) throw new Error("Check the currency column for three-letter currency codes.");
    const category = FINANCE_CATEGORIES.includes(cells[categoryIdx]) ? cells[categoryIdx] : "Uncategorized";
    const date = financeDate(cells[dateIdx]);
    return {
      id: uid("txn"),
      ws,
      date,
      description: description.slice(0, 160),
      amount,
      currency,
      category,
      account: account.slice(0, 80),
      source: "csv",
      externalId: `csv:${date}:${amount}:${description}:${account}${currency === "USD" ? "" : ":" + currency}`.toLowerCase(),
      createdAt: new Date().toISOString(),
    };
  }).filter((tx) => tx.amount !== 0);
}
function connectorLabel(connector) {
  if (connector.status === "ready") return "Ready";
  if (connector.status === "connected") return "Connected";
  if (connector.status === "requested") return "Connection requested";
  return "Ready to connect";
}

function financeScopeKey() { const account=session.get()||{}; return JSON.stringify([currentTenantId(),session.token(),account.sessionId,account.userId,account.orgId,account.orgRole,account.database,account.localCustomer]); }
function ensureFinanceScope() {
  const key=financeScopeKey();
  if(financeUi.scope!==key) { closeFinanceExpense(); closeFinanceExpenseLink(); closeInvoiceDraft(); closeInvoiceProjectLink(); discardInvoiceOriginal(); closeAccountingExport(); interruptInvoicePayment(); discardInvoiceVoid(); Object.assign(financeUi,{scope:key,loadedTenant:"",loadingTenant:"",ledgerVersion:0,invoicePaymentDraft:null,notice:"",serverSummary:null,state:"idle",connectors:null,manualDraft:null,pendingTransaction:null,pendingImport:null,busy:false,denied:false,invoiceState:"idle",invoices:null,invoiceVersion:0,invoiceIssueDraft:null,invoiceError:"",invoicePage:0,currency:"USD",txPage:0,txFilter:"all",manageOpen:false,question:"",receipts:new Map(),receiptDraft:null,paymentTransactions:new Map(),invoiceMatchDraft:null,invoiceNotice:"",invoiceSearch:"",invoiceStatus:"all",invoiceAge:"all",openInvoiceId:"",collectionLedger:null}); }
  return key;
}
let invoiceDraft = null;
let invoiceImportReading = null;
const documentInvoiceReviews = new WeakMap();
let invoiceProjectEditor = null;
let invoiceOriginalDraft = null;
let invoiceLoadGeneration = 0;
let activeInvoiceRead = null;
let ledgerLoadGeneration = 0;
const expenseReviews = new WeakMap();
const savedTransactionPageSize = 18;
const financeScopeCurrent = scope => scope===financeUi.scope&&scope===financeScopeKey();
const financeManager = () => !(isDatabaseSession() && !canManageActiveOrg()) && !(session.get()?.localCustomer && !canManageActiveOrg());
export function savedInvoiceView(raw,tenant) {
  const text=(v,max)=>typeof v==="string"&&v.length<=max&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(v),minor=v=>Number.isSafeInteger(v)&&Math.abs(v)<=100000000000,date=v=>text(v,10)&&/^\d{4}-\d{2}-\d{2}$/u.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
  if(raw?.ok!==true||raw.tenant_id!==tenant||raw.tenantId!==tenant||!Number.isSafeInteger(raw.version)||raw.version<1||!Array.isArray(raw.invoices)||raw.invoices.length>5000)throw new Error("Saved invoices could not be verified. Refresh to check them.");
  const ids=new Set();
  return raw.invoices.map(row=>{if(!row||!text(row.id,90)||!row.id||ids.has(row.id)||row.tenantId!==tenant||!text(row.number,90)||(row.originalInvoiceNumber!==undefined&&(!row.originalInvoiceNumber||normalizeInvoiceOriginalNumber(row.originalInvoiceNumber)!==row.originalInvoiceNumber))||!["draft","sent","paid","void"].includes(row.status)||!text(row.clientName,160)||(row.clientCompany!==undefined&&!text(row.clientCompany,180))||!text(row.clientEmail,160)||!text(row.clientAddress,400)||!date(row.issueDate)||!date(row.dueDate)||(row.issuedOn!==undefined&&!date(row.issuedOn))||!validSavedInvoiceVoid(row,date,text)||!text(row.currency,3)||!/^[A-Z]{3}$/u.test(row.currency)||!["subtotalMinor","taxMinor","discountMinor","totalMinor"].every(key=>minor(row[key]))||!Number.isFinite(row.taxRatePct)||row.taxRatePct<0||row.taxRatePct>100||!text(row.notes,800)||(row.originalAttachment!==undefined&&!financeReceiptAttachmentView(row.originalAttachment))||!["manual","phantom_ai","document_analysis"].includes(row.source)||!text(row.updatedAt,80)||!Number.isFinite(Date.parse(row.updatedAt))||!Array.isArray(row.lineItems)||!row.lineItems.length||row.lineItems.length>100||!row.lineItems.every(line=>line&&text(line.description,180)&&Number.isFinite(line.quantity)&&line.quantity>=.01&&line.quantity<=100000&&minor(line.unitPriceMinor)&&minor(line.amountMinor)))throw new Error("Saved invoices could not be verified. Refresh to check them.");ids.add(row.id);return{...row,lineItems:row.lineItems.map(line=>({...line}))};});
}
function validSavedInvoiceVoid(row, date, text) {
  if (row.voidedOn === undefined && row.voidReason === undefined) return true;
  return row.status === "void" && date(row.voidedOn) && text(row.voidReason, 500) &&
    validInvoiceVoidReason(row.voidReason) && (!row.issuedOn || row.voidedOn >= row.issuedOn);
}

function applySavedInvoiceRows(rows, version) {
  if (version < financeUi.invoiceVersion && !financeUi.invoices) {
    throw new Error("Saved invoices could not be verified. Refresh to check them.");
  }
  if (version >= financeUi.invoiceVersion) {
    financeUi.invoiceVersion = version;
    financeUi.invoices = rows;
    const issueDateDraft = financeUi.invoiceIssueDraft;
    if (issueDateDraft?.mode === "historical" && !issueDateDraft.attempt) {
      const fresh = rows.find(row => row.id === issueDateDraft.id);
      if (!canRecordHistoricalInvoiceIssuance(fresh)) {
        financeUi.invoiceIssueDraft = null;
        financeUi.invoiceNotice = "The saved invoice changed. Review its current status and issue date.";
      } else if (issueDateDraft.needsRefresh) {
        issueDateDraft.expectedUpdatedAt = fresh.updatedAt;
        issueDateDraft.expectedStatus = fresh.status;
        issueDateDraft.needsRefresh = false;
      }
    }
    const draft = financeUi.invoiceVoidDraft;
    if (draft && !draft.attempt) {
      const fresh = rows.find(row => row.id === draft.id);
      if (!canVoidSavedInvoice(fresh) || fresh.updatedAt !== draft.expectedUpdatedAt) {
        discardInvoiceVoid();
        financeUi.invoiceNotice = "The saved invoice changed. Review it before voiding.";
      }
    }
  }
  financeUi.invoiceState = "ready";
  financeUi.invoiceError = "";
  financeUi.denied = false;
}

function invoiceAmount(value,currency) {try{return new Intl.NumberFormat(undefined,{style:"currency",currency}).format(value/100);}catch{return currency+" "+(value/100).toFixed(2);}}
function canCreateInvoice(scope) {
  return financeScopeCurrent(scope) && financeServerAvailable() && financeManager() && !financeUi.denied;
}

function canImportCustomerInvoice(scope) {
  return currentTenantId() === "client-chicagoshots" && canCreateInvoice(scope) && canManageActiveOrg();
}

function canPrepareInvoiceEmail(invoice, scope) {
  return currentTenantId() === "client-chicagoshots" && invoice?.tenantId === "client-chicagoshots" &&
    canCreateInvoice(scope) && canManageActiveOrg() && canRecordInvoiceIssuance(invoice) &&
    financeUi.invoiceIssueDraft?.id !== invoice.id && financeUi.invoiceVoidDraft?.id !== invoice.id &&
    invoiceDraft?.existing?.id !== invoice.id;
}

function overdueReminderAmount(invoice, balances, today) {
  if (invoice?.status !== "sent" || !validInvoiceIssuedOn(invoice.issuedOn, today) ||
      !validInvoiceIssuedOn(invoice.dueDate, today) || invoice.dueDate === today) return null;
  const balance = balances.overdue?.get(invoice.id) ?? balances.receivables?.items.get(invoice.id)?.balanceMinor;
  return Number.isSafeInteger(balance) && balance > 0 ? balance : null;
}

function canPrepareInvoiceReminder(invoice, scope) {
  return currentTenantId() === "client-chicagoshots" && invoice?.tenantId === "client-chicagoshots" &&
    canCreateInvoice(scope) && canManageActiveOrg() && isInvoiceCollectionStatus(financeUi.invoiceStatus) &&
    financeUi.collectionLedger?.state === "ready" && financeUi.invoicePaymentDraft?.invoiceId !== invoice.id &&
    financeUi.invoiceVoidDraft?.id !== invoice.id && !financeUi.busy;
}

function invoiceEmailAction(invoice, scope, balances, today) {
  const initialEmail = canPrepareInvoiceEmail(invoice, scope);
  const reminder = canPrepareInvoiceReminder(invoice, scope) && overdueReminderAmount(invoice, balances, today) !== null;
  if (!initialEmail && !reminder) return "";
  const action = reminder ? "invoice-payment-reminder" : "invoice-email-prepare";
  const label = reminder ? "Prepare payment reminder" : "Prepare invoice email";
  return `<button type="button" class="btn" data-act="${action}" data-id="${esc(invoice.id)}">${label}</button>
    <div data-invoice-email-slot></div>`;
}

function closeInvoiceDraft(draft = invoiceDraft) {
  if (!draft || invoiceDraft !== draft) return;
  invoiceDraft = null;
  draft.abort.abort();
  draft.observer?.disconnect();
  draft.composer?.destroy();
  draft.mount.remove();
}

function closeInvoiceProjectLink() {
  const editor = invoiceProjectEditor;
  if (!editor) return;
  invoiceProjectEditor = null;
  editor.observer?.disconnect();
  editor.controller?.destroy();
  editor.mount.remove();
}

const isInvoiceProjectId = value => typeof value === "string" &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(value);

function canLinkSavedInvoice(invoice, scope) {
  const tenant = currentTenantId();
  return tenant === "client-chicagoshots" && canCreateInvoice(scope) && invoice?.tenantId === tenant &&
    invoice.status !== "void" && financeUi.invoiceVoidDraft?.id !== invoice.id && (invoice.clientContactId == null || isInvoiceProjectId(invoice.clientContactId)) &&
    (invoice.projectId == null || isInvoiceProjectId(invoice.projectId));
}

function invoiceProjectLinkAction(invoice, scope, canOpenProject) {
  if (!canLinkSavedInvoice(invoice, scope)) return "";
  const id = esc(invoice.id);
  const open = canOpenProject && canManageActiveOrg() && invoice.projectId
    ? `<button class="btn" type="button" data-act="invoice-open-linked-project" data-id="${id}" data-project-id="${esc(invoice.projectId)}">Open linked project</button>` : "";
  const change = invoice.projectId ? "Change project" : "Link to project";
  return `${open}<button class="btn btn-quiet" type="button" data-act="invoice-project-link" data-id="${id}">${change}</button>`;
}

function openInvoiceProjectLink(invoice, panel, rerender, scope, { onLogCompletedWork, preferredProjectId } = {}) {
  if (invoiceProjectEditor?.mount.isConnected) {
    invoiceProjectEditor.controller.focus();
    return;
  }
  const slot = panel?.querySelector("[data-invoice-project-link-slot]");
  if (!slot || !canLinkSavedInvoice(invoice, scope)) return;
  closeInvoiceProjectLink();
  const tenant = currentTenantId(), document = slot.ownerDocument;
  const view = panel.closest("[data-workspace-page-body], [data-overlay-body]") ||
    panel.closest("[data-accounting-tab-body]")?.parentElement?.parentElement || panel.parentElement;
  const mount = document.createElement("div");
  mount.dataset.preserveWorkspace = "";
  const editor = { mount, invoice, controller: null, observer: null };
  invoiceProjectEditor = editor;
  financeUi.openInvoiceId = invoice.id;
  slot.replaceChildren(mount);
  const current = () => invoiceProjectEditor === editor && canCreateInvoice(scope) && mount.isConnected;

  async function finish() {
    const id = editor.invoice.id;
    closeInvoiceProjectLink();
    await rerender();
    if (!financeScopeCurrent(scope) || !view?.isConnected) return;
    const row = [...view.querySelectorAll("[data-saved-invoice]")].find(item => item.dataset.savedInvoice === id);
    row?.scrollIntoView({ block: "nearest" });
    row?.querySelector("summary")?.focus({ preventScroll: true });
  }

  editor.controller = mountInvoiceProjectLink(mount, {
    invoice, isCurrent: current, preferredProjectId,
    onLogCompletedWork: onLogCompletedWork && (() => current() && canLinkSavedInvoice(editor.invoice, scope) &&
      !editor.invoice.projectId && onLogCompletedWork(editor.invoice)),
    async loadProjects({ signal }) {
      const data = await invoiceDirectoryRead("/api/business-workspaces/records", tenant, signal);
      const verified = expenseProjectChoices(data, tenant);
      const clients = new Map();
      for (const row of data.records) {
        if (row?.kind !== "project" || !isInvoiceProjectId(row.id)) continue;
        if (clients.has(row.id) || (row.clientContactId != null && !isInvoiceProjectId(row.clientContactId))) {
          throw new Error("Saved project client links could not be verified.");
        }
        clients.set(row.id, row.clientContactId || null);
      }
      return verified.map(row => ({ ...row, clientContactId: clients.get(row.id) ?? null }));
    },
    async reloadInvoice() {
      await loadSavedInvoices(rerender, true);
      if (!current() || financeUi.invoiceState !== "ready") throw new Error("Saved invoices could not be refreshed.");
      const saved = financeUi.invoices.find(row => row.id === invoice.id);
      if (!canLinkSavedInvoice(saved, scope)) throw new Error("This invoice is no longer available for project changes.");
      editor.invoice = saved;
      return saved;
    },
    async save(attempt) {
      if (!current()) throw new Error("Reopen the invoice in the active workspace.");
      let payload;
      try {
        payload = await saveInvoiceProjectLink(invoice.id, attempt);
      } catch (error) {
        if (current() && [401, 403].includes(error.status)) {
          ++invoiceLoadGeneration;
          forgetDeniedFinance();
          void rerender();
        }
        throw error;
      }
      if (!current()) return;
      const rows = savedInvoiceView({ ...payload?.document, ok: payload?.ok, tenant_id: payload?.tenant_id }, tenant);
      const saved = rows.find(row => row.id === invoice.id);
      const priorTime = Date.parse(attempt.expectedUpdatedAt);
      const appliedTime = Date.parse(payload.appliedUpdatedAt);
      const currentTime = Date.parse(saved?.updatedAt);
      const expectedClientContactId = attempt.repairClientLink ? attempt.clientContactId : (editor.invoice.clientContactId ?? null);
      if (!saved || saved.number !== editor.invoice.number || payload.invoice?.id !== saved.id ||
          payload.invoice.updatedAt !== saved.updatedAt || (payload.invoice.projectId ?? null) !== (saved.projectId ?? null) ||
          payload.appliedProjectId !== attempt.projectId || (attempt.repairClientLink && payload.appliedClientContactId !== expectedClientContactId) ||
          typeof payload.replayed !== "boolean" || typeof payload.changed !== "boolean" ||
          !Number.isFinite(appliedTime) || (payload.changed ? appliedTime <= priorTime : appliedTime !== priorTime) ||
          appliedTime > currentTime || (!payload.replayed && (
            appliedTime !== currentTime || (saved.projectId ?? null) !== attempt.projectId ||
            (saved.clientContactId ?? null) !== expectedClientContactId ||
            saved.status !== editor.invoice.status || saved.currency !== editor.invoice.currency || saved.totalMinor !== editor.invoice.totalMinor
          ))) throw new Error("The project link could not be confirmed. Retry the original change.");

      ++invoiceLoadGeneration;
      applySavedInvoiceRows(rows, payload.document.version);
      const activeInvoice = financeUi.invoices.find(row => row.id === invoice.id);
      const currentProjectId = activeInvoice?.projectId ?? null;
      financeUi.openInvoiceId = invoice.id;
      if (!filteredSavedInvoices().some(row => row.id === invoice.id)) {
        financeUi.invoiceSearch = "";
        if (activeInvoice && !invoiceMatchesStatus(activeInvoice)) financeUi.invoiceStatus = "all";
      }
      financeUi.invoicePage = Math.floor(Math.max(0, filteredSavedInvoices().findIndex(row => row.id === invoice.id)) / 20);
      financeUi.invoiceNotice = currentProjectId !== attempt.projectId
        ? "Original change confirmed. The project link has since changed."
        : attempt.repairClientLink && (activeInvoice?.clientContactId ?? null) !== attempt.clientContactId
          ? "Original repair confirmed. The invoice client link has since changed."
          : attempt.repairClientLink ? "Invoice client link repaired. Billing details and payment history were preserved."
            : currentProjectId ? "Invoice project link saved." : "Invoice project link removed.";
      await finish();
    },
    onClose: () => { if (current()) void finish(); },
  });
  editor.observer = new MutationObserver(() => { if (!current() && invoiceProjectEditor === editor) closeInvoiceProjectLink(); });
  editor.observer.observe(document.body, { childList: true, subtree: true });
  mount.scrollIntoView({ block: "nearest" });
  editor.controller.focus();
}

async function invoiceDirectoryRead(url, tenant, signal) {
  const account = session.get() || {};
  const response = await fetch(url, {
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    headers: { Authorization: "Bearer " + session.token(), "x-phantomforce-business": tenant,
      ...(account.sessionId ? { "x-phantomforce-session": account.sessionId } : {}) },
  });
  if (!response.ok) throw new Error("Could not load billing details.");
  const data = await response.json();
  if (data.ok !== true || (data.tenant_id !== undefined && data.tenant_id !== tenant)) throw new Error("Could not verify billing details.");
  return data;
}

function beginInvoiceDraft(host, rerender, { projectId = "", projectDrafts = [], existing = null, matchedMinor = 0,
  documentReview = null, originalImport = null, isCurrent = () => true } = {}) {
  const scope = ensureFinanceScope(), tenant = currentTenantId();
  if (!host?.isConnected || !canCreateInvoice(scope) || !isCurrent() || (existing && !canRecordInvoiceIssuance(existing))) return false;
  closeInvoiceDraft();
  const mount = host.ownerDocument.createElement("div");
  mount.dataset.preserveWorkspace = "";
  const draft = { mount, projectId, abort: new AbortController(), composer: null, observer: null,
    attempt: documentReview?.attempt ?? null, existing, originalImport };
  if (projectId) host.querySelector('[data-act="invoice-compose"]')?.remove();
  invoiceDraft = draft;
  financeUi.invoiceNotice = "";
  host.querySelector("[data-invoice-composer-slot]")?.replaceChildren(mount);
  const authorized = () => invoiceDraft === draft && canCreateInvoice(scope) && isCurrent();
  const current = () => authorized() && mount.isConnected;
  const onClose = () => {
    if (!current()) return;
    closeInvoiceDraft(draft);
    rerender();
    const owner = host.ownerDocument;
    const editButton = existing && [...owner.querySelectorAll('[data-act="invoice-edit"]')]
      .find(button => button.dataset.id === existing.id);
    editButton?.scrollIntoView({ block: "nearest" });
    const opener = originalImport ? '[data-act="invoice-import"]' : '[data-act="invoice-compose"]';
    (editButton || owner.querySelector(opener))?.focus({ preventScroll: true });
  };

  draft.observer = new MutationObserver(() => {
    if (!current()) closeInvoiceDraft(draft);
  });
  draft.observer.observe(host.ownerDocument.body, { childList: true, subtree: true });

  async function saveDraft(invoice, { issuedOn, originalInvoiceNumber } = {}) {
    if (!current()) throw new Error("Reopen Invoices in the active business.");
    if (projectId && invoice.projectId !== projectId) throw new Error("Reopen the saved project to check its billing details.");
    if (documentReview) invoice = { ...invoice, source: 'document_analysis' };
    const signature = JSON.stringify(issuedOn === undefined && originalInvoiceNumber === undefined ? invoice : { invoice, issuedOn, originalInvoiceNumber });
    if (!draft.attempt) {
      draft.attempt = { key: crypto.randomUUID(), signature, invoice, issuedOn, originalInvoiceNumber };
      if (documentReview && !originalImport) documentReview.attempt = draft.attempt;
    }
    if (signature !== draft.attempt.signature) {
      throw Object.assign(new Error("Finish confirming the first save before changing this draft."), { retryExact: true });
    }
    let response;
    try {
      if (existing) {
        response = await updateInvoiceDraftOnServer(existing.id, {
          invoice: draft.attempt.invoice, requestId: draft.attempt.key, expectedUpdatedAt: existing.updatedAt, signal: draft.abort.signal,
        });
      } else if (originalImport) {
        if (!draft.attempt.original) {
          const encoded = await encodeFinanceReceiptFile(originalImport.file).catch(() => null);
          if (!current()) return;
          if (!encoded?.sha256) {
            draft.attempt = null;
            throw Object.assign(new Error("The original file could not be verified. Choose it again."), { retryResolved: true });
          }
          draft.attempt.original = encoded;
        }
        response = await importCustomerInvoiceOnServer(draft.attempt.invoice, {
          idempotencyKey: draft.attempt.key, originalAttachment: draft.attempt.original.attachment,
          issuedOn: draft.attempt.issuedOn, originalInvoiceNumber: draft.attempt.originalInvoiceNumber,
          signal: draft.abort.signal,
        });
      } else {
        response = await createInvoiceOnServer(draft.attempt.invoice, { idempotencyKey: draft.attempt.key,
          signal: AbortSignal.any([draft.abort.signal, AbortSignal.timeout(20000)]) });
      }
      if (!current()) return;
      if (response?.ok !== true || response.tenant_id !== tenant) throw new Error("Invoice save could not be confirmed.");
      const rows = savedInvoiceView({ ...response.document, ok: true, tenant_id: response.tenant_id }, tenant);
      const saved = rows.find(row => row.id === response.invoice?.id);
      const confirmedDocumentReplay = Boolean(documentReview && response.created === false);
      if (!saved || saved.number !== response.invoice.number ||
          (!existing && !confirmedDocumentReplay && ((invoice.projectId && saved.projectId !== invoice.projectId)
            || (invoice.clientContactId && saved.clientContactId !== invoice.clientContactId)))) {
        throw new Error("Invoice save could not be confirmed.");
      }
      if (originalImport) {
        const { attachment, sha256 } = draft.attempt.original;
        const stored = saved.originalAttachment;
        if (typeof response.created !== "boolean" || typeof response.duplicateOriginal !== "boolean" ||
            response.originalSha256 !== sha256 || (response.created && (response.duplicateOriginal ||
              stored?.sha256 !== sha256 || stored.fileName !== attachment.file_name ||
              stored.mediaType !== attachment.media_type || stored.byteLength !== originalImport.file.size)) ||
            (!response.duplicateOriginal && (saved.originalInvoiceNumber !== draft.attempt.originalInvoiceNumber ||
              response.invoice.originalInvoiceNumber !== saved.originalInvoiceNumber))) {
          throw new Error("The saved invoice and original could not be verified.");
        }
      }
      const expectedIssuedOn = draft.attempt.issuedOn;
      if (documentReview && !response.duplicateOriginal) {
        const expectedStatus = expectedIssuedOn ? "sent" : "draft";
        const matchesDocument = row => row.status === expectedStatus && row.issuedOn === expectedIssuedOn &&
          row.currency === invoice.currency && row.issueDate === invoice.issueDate && row.dueDate === invoice.dueDate;
        if (saved.source !== "document_analysis" || (!confirmedDocumentReplay && !matchesDocument(saved))) {
          throw new Error("Invoice save could not be confirmed.");
        }
        if (originalImport && response.created) {
          const reported = response.invoice;
          if (!matchesDocument(reported) || reported.source !== saved.source || saved.projectId !== invoice.projectId ||
              reported.projectId !== saved.projectId || reported.clientContactId !== saved.clientContactId) {
            throw new Error("Invoice save could not be confirmed.");
          }
        }
      }
      if (existing) {
        const applied = Date.parse(response.appliedUpdatedAt);
        const currentVersion = Date.parse(saved.updatedAt);
        const expected = Date.parse(existing.updatedAt);
        if (saved.id !== existing.id || saved.number !== existing.number ||
            saved.projectId !== existing.projectId || saved.clientContactId !== existing.clientContactId ||
            response.invoice.updatedAt !== saved.updatedAt || typeof response.changed !== "boolean" ||
            typeof response.replayed !== "boolean" || !Number.isFinite(applied) ||
            (response.changed ? applied <= expected : applied !== expected) ||
            applied > currentVersion || (!response.replayed && (applied !== currentVersion || !canRecordInvoiceIssuance(saved)))) {
          throw new Error("Invoice edit could not be confirmed.");
        }
      }
      ++invoiceLoadGeneration;
      applySavedInvoiceRows(rows, response.document.version);
      if (!existing || !filteredSavedInvoices().some(row => row.id === saved.id)) financeUi.invoiceSearch = "";
      if (originalImport || !invoiceMatchesStatus(saved)) financeUi.invoiceStatus = "all";
      const position = filteredSavedInvoices().findIndex(row => row.id === saved.id);
      financeUi.invoicePage = Math.floor(Math.max(0, position) / 20);
      financeUi.openInvoiceId = saved.id;
      financeUi.invoiceNotice = existing
        ? (response.replayed ? "Original changes confirmed · " : response.changed ? "Draft updated · " : "Draft is up to date · ") + saved.number
        : originalImport
          ? (response.created ? (expectedIssuedOn ? "Issued invoice and original saved · " : "Draft and original saved · ")
            : saved.originalAttachment?.sha256 !== response.originalSha256 ? "Invoice found with a changed original · "
            : response.duplicateOriginal ? "Original already saved with · "
              : saved.status === "draft" ? "Draft and original already saved · " : "Invoice and original already saved · ") + saved.number
          : (response.created === false ? "Draft already saved · " : "Draft saved · ") + saved.number;
      if (documentReview && !originalImport) {
        documentReview.savedId = saved.id;
        documentReview.attempt = null;
      }
    } catch (error) {
      if (!current() || error?.retryResolved) throw error;
      if ((existing || originalImport) && [401, 403].includes(error.status)) {
        ++invoiceLoadGeneration;
        forgetDeniedFinance();
        financeUi.invoiceNotice = originalImport ? "Current workspace access is required to import an invoice."
          : "Current workspace access is required to edit an invoice.";
        rerender();
        throw error;
      }
      if (existing && error.code === "INVOICE_DRAFT_MATCHED_TOTAL_CONFLICT") {
        draft.attempt = null;
        throw Object.assign(new Error("The total must cover the payments already matched to this invoice."), { retryResolved: true });
      }
      if (existing && [404, 409].includes(error.status)) {
        draft.attempt = null;
        draft.reloadPayments = error.code === "INVOICE_DRAFT_CURRENCY_CONFLICT";
        const message = draft.reloadPayments
          ? "This draft has matched payments in its saved currency. Reload the saved draft before editing again."
          : "The saved invoice changed. Reload it before editing again.";
        throw Object.assign(new Error(message), { reloadRequired: true });
      }
      const importRejected = originalImport && [
        "INVOICE_IMPORT_DUPLICATE_CONFLICT", "INVOICE_CLIENT_PROJECT_MISMATCH", "INVOICE_CAPACITY", "INVOICE_ID_CONFLICT",
      ].includes(error.code);
      if (importRejected || (error.status >= 400 && error.status < 500 && ![408, 409, 425, 429].includes(error.status))) {
        if (existing || documentReview) error.retryResolved = true;
        if (documentReview) documentReview.attempt = null;
        draft.attempt = null;
        throw error;
      }
      throw Object.assign(new Error("The save could not be confirmed. Retry to check this draft."), { retryExact: true });
    }
    closeInvoiceDraft(draft);
    await rerender();
    if (canCreateInvoice(scope) && isCurrent()) {
      const savedSummary = [...host.ownerDocument.querySelectorAll("[data-saved-invoice]")]
        .find(row => row.dataset.savedInvoice === financeUi.openInvoiceId)?.querySelector("summary");
      if (existing || originalImport) savedSummary?.scrollIntoView({ block: "nearest" });
      savedSummary?.focus({ preventScroll: true });
    }
    return response;
  }

  async function reloadEditedInvoice() {
    if (!existing || !current()) return;
    const [, ledger] = await Promise.allSettled([
      loadSavedInvoices(rerender, true),
      loadFinanceLedger({ signal: draft.abort.signal }),
    ]);
    if (!current()) return;
    if (financeUi.invoiceState !== "ready") throw new Error("Saved invoices could not be reloaded. Try again.");
    if (ledger.status === "fulfilled") {
      const snapshot = financePayload(ledger.value, tenant);
      applyServerFinanceDocument(snapshot, currentWs());
      financeUi.state = "ready";
    } else if (draft.reloadPayments) {
      throw new Error("Matched payments could not be refreshed. Try again.");
    }
    const fresh = financeUi.invoices?.find(row => row.id === existing.id);
    const owner = mount.ownerDocument;
    closeInvoiceDraft(draft);
    financeUi.openInvoiceId = fresh?.id || "";
    if (!canRecordInvoiceIssuance(fresh)) financeUi.invoiceNotice = fresh ? "This invoice is no longer an editable draft." : "This invoice is no longer available.";
    await rerender();
    if (!financeScopeCurrent(scope) || !isCurrent()) return;
    const newHost = owner.querySelector("[data-saved-invoices]");
    if (canRecordInvoiceIssuance(fresh)) {
      const paymentViews = invoicePaymentViews([fresh], financeUi.state === "ready" ? [...financeUi.paymentTransactions.values()] : null);
      beginInvoiceDraft(newHost, rerender, { existing: fresh, matchedMinor: paymentViews?.get(fresh.id)?.matchedMinor ?? 0, isCurrent });
    } else if (fresh) {
      [...owner.querySelectorAll("[data-saved-invoice]")].find(row => row.dataset.savedInvoice === fresh.id)?.querySelector("summary")?.focus({ preventScroll: true });
    }
  }

  const startComposer = (clients = [], projects = []) => {
    const edit = existing ? {
      number: existing.number, projectLabel: existing.projectId ? "Saved project" : "",
      clientLabel: existing.clientContactId ? [existing.clientName, existing.clientCompany].filter(Boolean).join(" · ") : "",
      currencyLocked: matchedMinor > 0, matchedMinor,
    } : undefined;
    draft.composer = mountInvoiceComposer(mount, {
      clients, projects, defaults: existing || documentReview?.attempt?.invoice || documentReview?.defaults || { projectId },
      fixedProjectId: projectId || undefined, documentReview, retryInvoice: documentReview?.attempt?.invoice,
      originalImport: originalImport ? { fileName: originalImport.file.name, needsManualDetails: originalImport.needsManualDetails } : null,
      edit, saveDraft, isCurrent: current, onClose, onReload: reloadEditedInvoice,
    });
    draft.composer.focus();
  };

  async function loadOptions() {
    const signal = draft.abort.signal;
    if (projectId) {
      mount.innerHTML = '<p role="status">Loading project billing details…</p><button type="button" class="btn btn-quiet" data-invoice-project-cancel>Cancel</button>';
      mount.querySelector("[data-invoice-project-cancel]").addEventListener("click", onClose);
    }
    const [contactsResult, projectsResult] = await Promise.allSettled([
      invoiceDirectoryRead(`/orgs/${encodeURIComponent(tenant)}/crm`, tenant, signal),
      invoiceDirectoryRead(`/api/business-workspaces/records?tenant_id=${encodeURIComponent(tenant)}`, tenant, signal),
    ]);
    if (!current()) return;
    const contacts = contactsResult.value?.contacts;
    const projects = projectsResult.value?.records;
    const clients = Array.isArray(contacts) ? contacts.filter(row => row?.ws === tenant && typeof row.id === "string" && typeof row.name === "string").map(row => ({
      id: row.id, name: row.name, email: row.email, company: row.organization || row.company,
    })) : [];
    const invoiceProjects = Array.isArray(projects) ? projects.filter(row => row?.tenantId === tenant && row.ws === tenant && row.kind === "project" && typeof row.id === "string" && typeof row.title === "string").map(row => ({
      id: row.id, title: row.title, customer: row.customer, clientContactId: row.clientContactId,
    })) : [];
    if (projectId && !invoiceProjects.some(row => row.id === projectId)) {
      mount.innerHTML = '<p role="alert">This project could not be loaded for billing.</p><button type="button" class="btn" data-invoice-project-retry>Retry</button> <button type="button" class="btn btn-quiet" data-invoice-project-cancel>Cancel</button>';
      mount.querySelector("[data-invoice-project-retry]").addEventListener("click", loadOptions);
      mount.querySelector("[data-invoice-project-cancel]").addEventListener("click", onClose);
      mount.querySelector("[data-invoice-project-retry]").focus();
      return;
    }
    if (!draft.composer) startComposer(clients, invoiceProjects);
    const directoryStatus = contactsResult.status === "rejected" ? "CRM contacts are unavailable. Enter billing details directly."
      : projectsResult.status === "rejected" ? "Saved projects are unavailable." : "";
    draft.composer.update({ clients, projects: invoiceProjects, directoryStatus });
  }

  if (projectDrafts.length) {
    renderProjectInvoiceHandoff(mount, {
      drafts: projectDrafts,
      onOpen(invoiceId) {
        if (!current() || financeUi.invoiceState !== "ready" ||
            !projectDrafts.some(row => row.id === invoiceId) ||
            !financeUi.invoices?.some(row => row.id === invoiceId && row.projectId === projectId)) return false;
        const currentHost = mount.closest("[data-saved-invoices]");
        if (!currentHost) return false;
        closeInvoiceDraft(draft);
        return openSavedInvoiceRecord(invoiceId, { host: currentHost, rerender, isCurrent, projectId }) === "opened";
      },
      onNew() {
        if (!current() || financeUi.invoiceState !== "ready") return false;
        void loadOptions();
        return true;
      },
      onCancel: onClose,
    });
  } else {
    if (!projectId || existing) startComposer();
    if (!existing) void loadOptions();
  }
  mount.scrollIntoView({ block: "nearest" });
  return true;
}

export function openSavedInvoiceRecord(invoiceId, { host, rerender, isCurrent, contactId = null, projectId = null, linkedProjectId = null, completedProject } = {}) {
  if (!host?.isConnected || typeof isCurrent !== "function" || !isCurrent()
    || currentTenantId() !== "client-chicagoshots" || !financeServerAvailable() || !financeManager()) return "unavailable";
  const scope = ensureFinanceScope();
  if (financeUi.denied) return "unavailable";
  if (financeUi.invoiceState === "error") return projectId === null && !completedProject ? "unavailable" : "pending";
  if (["idle", "loading"].includes(financeUi.invoiceState)) return "pending";
  const stillCurrent = () => isCurrent() && financeScopeCurrent(scope) && !financeUi.denied;
  const invoice = financeUi.invoices?.find(row => row.id === invoiceId
    && (linkedProjectId !== null
      ? !row.clientContactId && row.projectId === linkedProjectId
      : contactId === null || row.clientContactId === contactId)
    && (projectId === null || row.projectId === projectId));
  if (!invoice) {
    financeUi.invoiceNotice = projectId !== null
      ? "This invoice is no longer available for the selected project."
      : "This saved invoice is no longer available.";
    queueMicrotask(() => { if (stillCurrent()) void rerender(); });
    return "unavailable";
  }
  const owner = host.ownerDocument;
  const canOfferCompletedProject = completedProject && canLinkSavedInvoice(invoice, scope) && !invoice.projectId &&
    invoice.updatedAt === completedProject.expectedInvoiceUpdatedAt && isInvoiceProjectId(completedProject.id);
  financeUi.invoiceNotice = completedProject && !canOfferCompletedProject
    ? "The job was saved. Review the current invoice before changing its project link." : "";
  financeUi.invoiceSearch = "";
  if (!invoiceMatchesStatus(invoice)) financeUi.invoiceStatus = "all";
  financeUi.invoicePage = Math.floor(filteredSavedInvoices().findIndex(row => row.id === invoiceId) / 20);
  financeUi.openInvoiceId = invoiceId;
  queueMicrotask(async () => {
    if (!stillCurrent()) return;
    await rerender();
    if (!stillCurrent()) return;
    const row = [...owner.querySelectorAll("[data-saved-invoice]")].find(item => item.dataset.savedInvoice === invoiceId);
    row?.scrollIntoView({ block: "nearest" });
    row?.querySelector("summary")?.focus({ preventScroll: true });
    const currentInvoice = financeUi.invoices?.find(item => item.id === invoiceId);
    if (canOfferCompletedProject && currentInvoice?.updatedAt === invoice.updatedAt && row) {
      openInvoiceProjectLink(currentInvoice, row.closest("[data-saved-invoices]"), rerender, scope, {
        preferredProjectId: completedProject.id,
      });
    }
  });
  return "opened";
}

export function openProjectInvoiceDraft(projectId, { host, rerender, isCurrent } = {}) {
  if (currentTenantId() !== "client-chicagoshots" || typeof projectId !== "string" || !projectId ||
      !host?.isConnected || !isCurrent?.() || !canCreateInvoice(ensureFinanceScope())) return "unavailable";
  if (financeUi.invoiceState !== "ready") {
    host.querySelector('[data-act="invoice-compose"]')?.setAttribute("disabled", "");
    return "pending";
  }
  const projectDrafts = financeUi.invoices.filter(row => row.projectId === projectId && canRecordInvoiceIssuance(row));
  return beginInvoiceDraft(host, rerender, { projectId, projectDrafts, isCurrent }) ? "opened" : "unavailable";
}

export function openDocumentInvoiceReview(review, { host, rerender, isCurrent } = {}) {
  if (!host?.isConnected || !isCurrent?.() || currentTenantId() !== 'client-chicagoshots' ||
      !canManageActiveOrg() || !canCreateInvoice(ensureFinanceScope()) || !review || typeof review !== 'object') return 'unavailable';
  if (financeUi.invoiceState !== 'ready') return financeUi.denied ? 'unavailable' : 'pending';
  let documentReview = documentInvoiceReviews.get(review);
  if (!documentReview) {
    documentReview = checkedDocumentInvoiceReview(review);
    if (!documentReview) return 'unavailable';
    documentInvoiceReviews.set(review, documentReview);
  }
  if (documentReview.savedId) return openSavedInvoiceRecord(documentReview.savedId, { host, rerender, isCurrent });
  if (invoiceDraft?.mount.isConnected) {
    invoiceDraft.composer?.focus();
    return 'unavailable';
  }
  return beginInvoiceDraft(host, rerender, { documentReview, isCurrent }) ? 'opened' : 'unavailable';
}

const invoiceStatusOptions = {
  all: "All statuses", draft: "Draft", sent: "Sent", "open-balance": "Open balance", overdue: "Overdue",
  paid: "Paid", void: "Void", "missing-issue-date": "Missing issue date",
};
const savedInvoicePageSize = 20;
const isInvoiceCollectionStatus = status => status === "overdue" || status === "open-balance";
const canVerifyInvoicePayments = () => currentTenantId() === "client-chicagoshots" && financeManager();
const usesMatchedPaymentStatus = status => canVerifyInvoicePayments() && canManageActiveOrg() &&
  (status === "all" || status === "paid" || status === "sent");

function needsMatchedPaymentStatus() {
  return usesMatchedPaymentStatus(financeUi.invoiceStatus) && financeUi.invoiceState === "ready" &&
    Boolean(financeUi.invoices?.some(row => row.status === "sent" && row.totalMinor > 0));
}

const canManageHistoricalIssueDates = () => currentTenantId() === "client-chicagoshots" && canManageActiveOrg();
const canSelectInvoiceStatus = status => Object.hasOwn(invoiceStatusOptions, status) &&
  (status !== "missing-issue-date" || canManageHistoricalIssueDates()) &&
  (!isInvoiceCollectionStatus(status) || canVerifyInvoicePayments());

function refreshSavedInvoiceStatus() {
  ++invoiceLoadGeneration;
  financeUi.invoiceState = "idle";
  financeUi.collectionLedger = null;
}

export function selectSavedInvoiceStatus(status, { refresh = false } = {}) {
  if (!canSelectInvoiceStatus(status) || !financeServerAvailable() || !financeManager()) return false;
  ensureFinanceScope();
  if (financeUi.denied) return false;
  Object.assign(financeUi, { invoiceStatus: status, invoiceAge: "all", invoiceSearch: "", invoicePage: 0, openInvoiceId: "", invoiceNotice: "" });
  if (refresh || isInvoiceCollectionStatus(status)) refreshSavedInvoiceStatus();
  return true;
}

function savedCollectionBalances() {
  const evidence = financeUi.collectionLedger;
  const status = financeUi.invoiceStatus;
  if (financeUi.invoiceState !== "ready" || !canSelectInvoiceStatus(status)) return {};
  const ready = evidence?.state === "ready" && evidence.version >= financeUi.ledgerVersion;
  const asOf = new Date();
  const options = { today: invoiceIssuanceToday(asOf), asOf };
  if (needsMatchedPaymentStatus()) {
    const paidIds = ready ? verifiedPaidInvoiceIds(financeUi.invoices, evidence.transactions, options) : null;
    return { paidIds, paidEvidenceState: paidIds ? "ready" : !evidence || evidence.state === "loading" ? "loading" : "error" };
  }
  if (!ready || !isInvoiceCollectionStatus(status)) return {};
  const result = status === "open-balance"
    ? { receivables: openInvoiceReceivables(financeUi.invoices, evidence.transactions, options) }
    : { overdue: overdueInvoiceBalances(financeUi.invoices, evidence.transactions, options) };
  if (financeUi.invoiceNotice && financeUi.openInvoiceId) {
    const focused = financeUi.invoices.find(row => row.id === financeUi.openInvoiceId);
    if (focused && verifiedPaidInvoiceIds([focused], evidence.transactions, options)?.has(focused.id)) {
      result.paidInvoiceId = focused.id;
    }
  }
  return result;
}

async function loadCollectionLedger(ws, rerender) {
  const scope = ensureFinanceScope();
  if ((!isInvoiceCollectionStatus(financeUi.invoiceStatus) && !needsMatchedPaymentStatus()) ||
      !canVerifyInvoicePayments() || !canCreateInvoice(scope)) return;
  const existing = financeUi.collectionLedger;
  if (existing) {
    // A store save can remount Accounting while the same ledger read settles.
    if (existing.state === "loading") existing.rerender = rerender;
    return;
  }
  const evidence = { state: "loading", rerender };
  financeUi.collectionLedger = evidence;
  const current = () => financeScopeCurrent(scope) && financeUi.collectionLedger === evidence;
  try {
    const payload = await loadFinanceLedger({ verifyPayments: true });
    if (!current()) return;
    const ledger = financePayload(payload, currentTenantId());
    if (payload.payment_evidence_verified !== true || ledger.version < financeUi.ledgerVersion) {
      throw new Error("Saved invoice payments could not be verified.");
    }
    Object.assign(evidence, { state: "ready", version: ledger.version, transactions: ledger.transactions });
    if (ledger.version > financeUi.ledgerVersion) applyServerFinanceDocument(ledger, ws);
  } catch (error) {
    if (!current()) return;
    if ([401, 403].includes(error.status)) forgetDeniedFinance();
    else evidence.state = "error";
  } finally {
    const renderCurrent = evidence.rerender;
    delete evidence.rerender;
    if (financeScopeCurrent(scope) && (financeUi.collectionLedger === evidence || financeUi.denied)) renderCurrent();
  }
}

function pendingCollectionPayment(row) {
  return row.status !== "void" && financeUi.invoicePaymentDraft?.invoiceId === row.id &&
    Boolean(financeUi.invoicePaymentDraft.attempt);
}

function pendingInvoiceVoid(row) {
  const draft = financeUi.invoiceVoidDraft;
  return Boolean(draft?.attempt && draft.id === row.id &&
    (financeUi.invoiceStatus === draft.originStatus || financeUi.invoiceStatus === "all"));
}

function invoiceMatchesStatus(row, { overdue, receivables, paidIds } = savedCollectionBalances()) {
  if (pendingInvoiceVoid(row)) return true;
  const status = financeUi.invoiceStatus;
  if (status === "overdue") return Boolean(overdue?.has(row.id) || pendingCollectionPayment(row));
  if (status === "open-balance") {
    const item = receivables?.items.get(row.id);
    return pendingCollectionPayment(row) || Boolean(item && (financeUi.invoiceAge === "all" || item.ageBand === financeUi.invoiceAge));
  }
  const pendingIssuance = financeUi.invoiceIssueDraft;
  const pending = pendingIssuance?.id === row.id && Boolean(pendingIssuance.attempt);
  if (status === "missing-issue-date") return canManageHistoricalIssueDates() &&
    (canRecordHistoricalInvoiceIssuance(row) || pending && pendingIssuance.mode === "historical");
  if (status === "draft") return canRecordInvoiceIssuance(row) || pending && pendingIssuance.mode !== "historical";
  if (paidIds?.has(row.id)) return status === "all" || status === "paid" ||
    (status === "sent" && pendingCollectionPayment(row));
  return status === "all" || row.status === status;
}

function filteredSavedInvoices(balances = savedCollectionBalances()) {
  const query = financeUi.invoiceSearch.trim().toLowerCase();
  const collecting = isInvoiceCollectionStatus(financeUi.invoiceStatus);
  const keepPaymentAttempt = collecting || financeUi.invoiceStatus === "sent";
  const rows = (financeUi.invoices || []).filter(row => invoiceMatchesStatus(row, balances) &&
    (pendingInvoiceVoid(row) || (keepPaymentAttempt && pendingCollectionPayment(row)) ||
      [row.number, invoiceOriginalNumber(row), row.clientName, row.clientCompany].some(value => String(value || "").toLowerCase().includes(query))));
  return collecting
    ? rows.sort((left, right) => left.dueDate.localeCompare(right.dueDate) || left.id.localeCompare(right.id))
    : rows;
}

function keepFullyPaidInvoiceVisible(invoice, ledger) {
  if (!invoice || ledger.version !== financeUi.ledgerVersion || financeUi.invoiceStatus !== "sent" ||
      !usesMatchedPaymentStatus("sent") || !verifiedPaidInvoiceIds([invoice], ledger.transactions)?.has(invoice.id)) return;
  financeUi.invoiceStatus = "all";
  financeUi.invoiceAge = "all";
  financeUi.invoiceSearch = "";
  financeUi.invoicePage = Math.floor(Math.max(0, filteredSavedInvoices().findIndex(row => row.id === invoice.id)) / savedInvoicePageSize);
}

function overdueAmount(minor, currency) {
  return new Intl.NumberFormat(undefined, {
    style: "currency", currency, currencyDisplay: "code", minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(minor / 100);
}

function invoiceRowSummary(row, { overdue, receivables, paidIds }) {
  const collecting = isInvoiceCollectionStatus(financeUi.invoiceStatus);
  const client = collecting ? row.clientCompany || row.clientName : row.clientName;
  const label = esc(row.number) + " · " + esc(client);
  const open = receivables?.items.get(row.id);
  if (open) {
    const days = open.daysPastDue;
    const timing = days === 0 ? "Due today" : days > 0 ? days + (days === 1 ? " day late" : " days late") : "Due " + row.dueDate;
    return label + ' · <span data-invoice-open-balance>' + esc(overdueAmount(open.balanceMinor, row.currency)) +
      ' remaining</span> · ' + esc(timing);
  }
  const balance = overdue?.get(row.id);
  const status = paidIds?.has(row.id) ? "Paid · matched" : invoiceStatusLabel(row);
  return Number.isSafeInteger(balance)
    ? label + ' · <span data-invoice-overdue-balance>' + esc(overdueAmount(balance, row.currency)) + " remaining</span> · Due " + esc(row.dueDate)
    : label + " · " + esc(invoiceAmount(row.totalMinor, row.currency)) + " " + esc(row.currency) + " · " + esc(status);
}

function openReceivablesMarkup(receivables) {
  if (!receivables) {
    const checking = !financeUi.collectionLedger || financeUi.collectionLedger.state === "loading";
    return '<p class="ws-note" data-invoice-open-status role="' + (checking ? 'status' : 'alert') + '">' +
      (checking ? "Checking due dates and matched payments…" : "Open balances could not be verified. Refresh open balances to try again.") + "</p>";
  }
  const displayTotals = totals => [...totals].sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, amount]) => esc(overdueAmount(amount, currency))).join(" · ");
  return `<section class="finance-aging" data-invoice-aging aria-labelledby="finance-aging-title">
    <div class="finance-panel-head"><h4 id="finance-aging-title">All open balances</h4>
      <strong>${displayTotals(receivables.totals) || "No open balances"}</strong></div>
    <p class="ws-note">After matched payments · As of ${esc(receivables.today)} (Chicago)</p>
    ${receivables.items.size ? `<ul class="finance-aging-grid">${receivables.bands.map(band =>
      `<li data-invoice-age-band="${esc(band.id)}"><span>${esc(band.label)}</span>
        <strong>${displayTotals(band.totals) || "—"}</strong>
        <small>${band.count} ${band.count === 1 ? "invoice" : "invoices"}</small></li>`).join("")}</ul>` : ""}
  </section>`;
}

function overdueInvoiceSummary(rows, balances) {
  if (!balances) {
    const checking = financeUi.invoiceState === "loading" || !financeUi.collectionLedger || financeUi.collectionLedger.state === "loading";
    return '<p class="ws-note" data-invoice-overdue-status role="' + (checking ? 'status' : 'alert') + '">' +
      (checking ? "Checking invoice due dates and matched payments…" : "Overdue balances could not be verified. Refresh overdue invoices to try again.") + "</p>";
  }
  const totals = new Map();
  for (const row of rows) {
    const amount = balances.get(row.id);
    if (amount > 0) totals.set(row.currency, (totals.get(row.currency) || 0) + amount);
  }
  return totals.size ? '<p class="ws-note" data-invoice-overdue-totals>' + [...totals].sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, total]) => esc(overdueAmount(total, currency)) + " remaining").join(" · ") + "</p>" : "";
}

function invoiceIssuanceMarkup(invoice, scope) {
  const draft = financeUi.invoiceIssueDraft?.id === invoice.id ? financeUi.invoiceIssueDraft : null;
  const mode = draft ? draft.mode : canManageHistoricalIssueDates() && canRecordHistoricalInvoiceIssuance(invoice) ? "historical" : undefined;
  return renderInvoiceIssuance({
    invoice,
    canManage: canCreateInvoice(scope) && (mode !== "historical" || canManageHistoricalIssueDates()) &&
      financeUi.invoiceVoidDraft?.id !== invoice.id && invoiceDraft?.existing?.id !== invoice.id &&
      (!financeUi.invoiceIssueDraft?.attempt || Boolean(draft)),
    mode,
    editing: Boolean(draft),
    issuedOn: draft?.issuedOn,
    busy: Boolean(draft?.busy),
    pending: Boolean(draft?.attempt),
    error: draft?.error,
  });
}

function invoiceEditAction(invoice, scope) {
  if (!canCreateInvoice(scope) || !canRecordInvoiceIssuance(invoice)) return "";
  const disabled = Boolean(invoiceDraft?.mount.isConnected || financeUi.invoiceIssueDraft || financeUi.invoiceVoidDraft?.id === invoice.id);
  return '<button type="button" class="btn" data-act="invoice-edit" data-id="' + esc(invoice.id) +
    '"' + (disabled ? " disabled" : "") + '>Edit draft</button>';
}

function hasActiveInvoicePayment(invoiceId) {
  if (currentTenantId() !== "client-chicagoshots") return false;
  const evidence = financeUi.collectionLedger;
  const transactions = evidence?.state === "ready" && evidence.version >= financeUi.ledgerVersion
    ? evidence.transactions : financeUi.state === "ready" ? financeUi.paymentTransactions.values() : [];
  for (const row of transactions) {
    if (row.invoiceMatch?.invoiceId === invoiceId && !row.testMode && !row.voidedAt) return true;
  }
  return false;
}

function mayStartInvoiceVoid(invoice, scope) {
  return currentTenantId() === "client-chicagoshots" && canCreateInvoice(scope) && invoice?.tenantId === currentTenantId()
    && canVoidSavedInvoice(invoice) && invoiceDraft?.existing?.id !== invoice.id && invoiceProjectEditor?.invoice.id !== invoice.id
    && financeUi.invoiceIssueDraft?.id !== invoice.id && financeUi.invoicePaymentDraft?.invoiceId !== invoice.id
    && financeUi.invoiceMatchDraft?.attempt?.invoiceId !== invoice.id;
}

function savedInvoiceVoidMarkup(invoice, scope, today) {
  const history = invoiceVoidHistory(invoice);
  const draft = financeUi.invoiceVoidDraft;
  const chicagoManager = currentTenantId() === "client-chicagoshots" && canCreateInvoice(scope);
  if (chicagoManager && draft?.id === invoice.id) {
    return history + renderInvoiceVoidForm({
      invoice, today, voidedOn: draft.voidedOn, reason: draft.reason, pending: Boolean(draft.attempt),
      busy: draft.busy, error: draft.error,
    });
  }
  return history + invoiceVoidAction({
    invoice, canManage: chicagoManager, disabled: Boolean(draft) || !mayStartInvoiceVoid(invoice, scope),
    protectedByPayment: chicagoManager && canVoidSavedInvoice(invoice) && hasActiveInvoicePayment(invoice.id),
  });
}

function savedOriginalInvoiceNumberMarkup(invoice) {
  const number = invoiceOriginalNumber(invoice);
  return number ? `<p class="ws-note" data-invoice-original-number>Original invoice number · ${esc(number)}</p>` : "";
}

function savedInvoicesMarkup(payments, today, balances, canOpenProject) {
  const state = financeUi.invoiceState, status = financeUi.invoiceStatus;
  const overdueOnly = status === "overdue", openOnly = status === "open-balance";
  const missingIssueDate = status === "missing-issue-date";
  const collecting = isInvoiceCollectionStatus(status);
  const { overdue, receivables, paidEvidenceState, paidInvoiceId } = balances;
  const viewPaidAction = paidInvoiceId
    ? '<button type="button" class="btn btn-quiet" data-act="invoice-view-paid" data-id="' + esc(paidInvoiceId) + '">View paid invoice</button>' : "";
  const checkingPaidEvidence = paidEvidenceState === "loading";
  const paidEvidenceNotice = paidEvidenceState === "error"
    ? '<p class="ws-note" data-invoice-paid-evidence-status role="alert">Matched payment status could not be verified. Refresh invoices to try again.</p>'
    : checkingPaidEvidence && status !== "all"
      ? '<p class="ws-note" data-invoice-paid-evidence-status role="status">Checking matched payments…</p>' : "";
  const awaitPaidEvidence = status === "paid" && (checkingPaidEvidence || paidEvidenceState === "error");
  const knownBalances = overdue || receivables;
  const rows = filteredSavedInvoices(balances);
  const page = Math.min(financeUi.invoicePage, Math.max(0, Math.ceil(rows.length / savedInvoicePageSize) - 1));
  if (state === "ready" && (!collecting || knownBalances)) financeUi.invoicePage = page;
  const shown = rows.slice(page * savedInvoicePageSize, (page + 1) * savedInvoicePageSize);
  const voidDraft = financeUi.invoiceVoidDraft;
  const pendingVoid = voidDraft?.attempt && (state !== "ready" || !shown.some(row => row.id === voidDraft.id))
    ? `<div class="invoice-void" data-invoice-void-pending data-preserve-workspace>
      <p>A void record still needs confirmation.</p>${voidDraft.error ? `<p role="alert">${esc(voidDraft.error)}</p>` : ""}
      <button class="btn" type="button" data-act="invoice-void-retry" data-id="${esc(voidDraft.id)}" ${voidDraft.busy ? "disabled" : ""}>Retry original void</button>
    </div>` : "";
  const issuance = financeUi.invoiceIssueDraft;
  const pendingIssueDate = issuance?.mode === "historical" && issuance.attempt && canManageHistoricalIssueDates() &&
    state === "ready" && !shown.some(row => row.id === issuance.id)
    ? `<div class="invoice-issuance" data-invoice-issue-pending data-preserve-workspace aria-busy="${issuance.busy}">
      <p>An issue date still needs confirmation.</p>${issuance.error ? `<p role="alert">${esc(issuance.error)}</p>` : ""}
      <button type="button" class="btn" data-act="invoice-issue-retry" data-id="${esc(issuance.id)}" ${issuance.busy ? "disabled" : ""}>Retry original issue date</button>
    </div>` : "";
  const ageFilter = openOnly ? `<label>Age by due date<select data-invoice-age${!receivables ? " disabled" : ""}>
    <option value="all">All due dates</option>
    ${RECEIVABLE_AGE_BANDS.map(band => `<option value="${esc(band.id)}"${financeUi.invoiceAge === band.id ? " selected" : ""}>${esc(band.label)}</option>`).join("")}
  </select></label>` : "";
  const filters = state === "ready" || collecting ? `<div class="finance-invoice-filters">
    <label class="finance-invoice-search">Find an invoice<input type="search" data-invoice-search maxlength="160" value="${esc(financeUi.invoiceSearch)}" placeholder="Invoice number, client, or company" aria-description="Includes the original number on an imported invoice"></label>
    <label>Invoice status<select data-invoice-status>${Object.entries(invoiceStatusOptions).filter(([value]) => canSelectInvoiceStatus(value)).map(([value, label]) =>
      `<option value="${value}"${financeUi.invoiceStatus === value ? " selected" : ""}>${label}</option>`).join("")}</select></label>
    ${ageFilter}
  </div>` : "";
  const emptyMessage = financeUi.invoiceSearch.trim() ? "No invoices match this search."
    : overdueOnly ? "No overdue invoices with a remaining balance."
    : openOnly ? (financeUi.invoiceAge === "all" ? "No open invoices with a remaining balance." : "No open invoices in this due-date range.")
    : missingIssueDate ? "No sent or paid invoices are missing an issue date."
    : financeUi.invoiceStatus === "draft" ? "No saved drafts to issue."
    : financeUi.invoiceStatus !== "all" ? "No invoices with this status." : "No saved invoices yet.";
  const importAction = canImportCustomerInvoice(financeUi.scope) && !invoiceDraft?.projectId ? `
    <button type="button" class="btn btn-quiet" data-act="invoice-import"
      ${state !== "ready" || invoiceImportReading || invoiceOriginalDraft ? "disabled" : ""}>${invoiceImportReading ? "Reading invoice…" : "Import customer invoice"}</button>
    <input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp" data-invoice-import-file hidden>` : "";
  return `<section class="finance-panel" data-saved-invoices><div class="finance-panel-head"><h3>Saved invoices</h3><div class="finance-toolbar">${canCreateInvoice(financeUi.scope) && !invoiceDraft?.projectId ? '<button type="button" class="btn btn-primary" data-act="invoice-compose">New invoice</button>' : ''}${importAction}<button type="button" class="btn btn-quiet" data-act="${collecting ? "invoice-overdue-refresh" : "invoice-refresh"}" ${state === "loading" || ((collecting || needsMatchedPaymentStatus()) && financeUi.collectionLedger?.state === "loading") ? "disabled" : ""}>${openOnly ? "Refresh open balances" : overdueOnly ? "Refresh overdue invoices" : state === "error" ? "Retry invoices" : "Refresh invoices"}</button></div></div><div data-invoice-composer-slot></div><div data-invoice-project-link-slot></div>${pendingVoid}${pendingIssueDate}${financeUi.invoiceNotice ? `<p role="status">${esc(financeUi.invoiceNotice)}</p>` : ''}${viewPaidAction}${collecting || missingIssueDate ? "" : '<p class="ws-note">Record when a draft has been sent or handed to the client. View matched payments on each invoice.</p>'}${filters}${paidEvidenceNotice}${state !== "ready" ? "" : openOnly ? openReceivablesMarkup(receivables) : overdueOnly ? overdueInvoiceSummary(rows, overdue) : ""}${state==="idle"||state==="loading"?'<p role="status">Loading saved invoices…</p>':state==="error"?`<p role="alert">${esc(financeUi.invoiceError||"Saved invoices are unavailable. Retry to check them.")}</p>`:!rows.length?(collecting && !knownBalances || awaitPaidEvidence ? "" : `<p>${emptyMessage}</p>`):`<p>Showing ${page*savedInvoicePageSize+1}–${page*savedInvoicePageSize+shown.length} of ${rows.length} ${collecting ? "invoices" : "saved invoices. Each amount keeps its invoice currency."}</p>${shown.map(row=>`<details data-saved-invoice="${esc(row.id)}"${row.id === financeUi.openInvoiceId ? ' open' : ''}><summary>${invoiceRowSummary(row, balances)}</summary>${savedOriginalInvoiceNumberMarkup(row)}<p>Invoice date ${esc(row.issueDate)} · Due ${esc(row.dueDate)}</p><p class="ws-note">${[row.clientCompany, row.clientEmail, row.clientAddress].filter(Boolean).map(esc).join(" · ")}</p><div role="list" aria-label="Invoice line items">${row.lineItems.map(line=>`<p role="listitem">${esc(line.description)} · ${line.quantity} × ${esc(invoiceAmount(line.unitPriceMinor,row.currency))} = ${esc(invoiceAmount(line.amountMinor,row.currency))}</p>`).join("")}</div><p>Subtotal ${esc(invoiceAmount(row.subtotalMinor,row.currency))} · Tax ${esc(invoiceAmount(row.taxMinor,row.currency))} (${row.taxRatePct}%) · Discount ${esc(invoiceAmount(row.discountMinor,row.currency))}</p><p><strong>Total ${esc(invoiceAmount(row.totalMinor,row.currency))} ${esc(row.currency)}</strong></p>${row.notes?`<p class="ws-note">${esc(row.notes)}</p>`:""}<p class="ws-note">Saved source: ${esc(row.source==="phantom_ai"?"PhantomBot":row.source==="document_analysis"?"Document analysis":"Manual entry")} · Updated ${esc(new Date(row.updatedAt).toLocaleString())}</p>${invoiceEditAction(row, financeUi.scope)}${invoiceProjectLinkAction(row, financeUi.scope, canOpenProject)}${invoiceIssuanceMarkup(row, financeUi.scope)}${renderInvoicePayments(payments?.get(row.id), row.currency, row.status, {
    canDownload: financeUi.state === "ready" && !financeUi.denied && financeManager(),
    canRecord: financeUi.state === "ready" && canCreateInvoice(financeUi.scope) && financeUi.invoiceVoidDraft?.id !== row.id,
    invoiceId: row.id, today,
    recording: financeUi.invoicePaymentDraft?.invoiceId === row.id ? financeUi.invoicePaymentDraft : null,
  })}${savedInvoiceVoidMarkup(row, financeUi.scope, today)}${invoiceOriginalMarkup(row, financeUi.scope)}${invoiceEmailAction(row, financeUi.scope, balances, today)}<button type="button" class="btn" data-act="invoice-print" data-id="${esc(row.id)}">Print / Save PDF</button></details>`).join("")}<div class="finance-toolbar">${page ? '<button type="button" class="btn btn-quiet" data-act="invoice-newer">' + (collecting ? "Previous" : "Newer invoices") + '</button>' : ""}${(page+1)*savedInvoicePageSize < rows.length ? '<button type="button" class="btn btn-quiet" data-act="invoice-older">' + (collecting ? "Next" : "Older invoices") + '</button>' : ""}</div>`}</section>`;
}
async function readSavedInvoiceSnapshot(tenant, isCurrent, signal) {
  const account = session.get() || {};
  const timeout = AbortSignal.timeout(15000);
  const response = await fetch("/api/invoices?tenant_id=" + encodeURIComponent(tenant), {
    cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: {
      Authorization: "Bearer " + session.token(),
      ...(account.sessionId ? { "x-phantomforce-session": account.sessionId } : {}),
      "x-phantomforce-business": tenant,
    },
  });
  if (!isCurrent()) {
    void response.body?.cancel().catch(() => {});
    return null;
  }
  if ([401, 403].includes(response.status)) {
    void response.body?.cancel().catch(() => {});
    throw Object.assign(new Error("Current workspace access is required to read saved invoices."), { status: response.status });
  }
  if (!response.ok) throw new Error("Saved invoices are unavailable. Retry to check them.");
  const reader = response.body?.getReader(), chunks = [], limit = 64 * 1024 * 1024;
  let size = 0;
  if (reader) {
    try {
      for (;;) {
        const part = await reader.read();
        if (!isCurrent()) { void reader.cancel().catch(() => {}); return null; }
        if (part.done) break;
        size += part.value.byteLength;
        if (size > limit) {
          void reader.cancel().catch(() => {});
          throw new Error("The saved invoice response is too large to display.");
        }
        chunks.push(part.value);
      }
    } finally {
      reader.releaseLock();
    }
  } else {
    const bytes = new TextEncoder().encode(await response.text());
    size = bytes.length;
    if (size > limit) throw new Error("The saved invoice response is too large to display.");
    chunks.push(bytes);
  }
  if (!isCurrent()) return null;
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  const document = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  return { rows: savedInvoiceView(document, tenant), version: document.version };
}

async function loadSavedInvoices(rerender, force = false) {
  const scope = ensureFinanceScope(), tenant = currentTenantId();
  if (!financeServerAvailable()) return;
  if (financeUi.invoiceState === "loading") {
    // Loading payment evidence can remount this page before the invoice read settles.
    if (activeInvoiceRead?.scope === scope && activeInvoiceRead.generation === invoiceLoadGeneration) {
      activeInvoiceRead.rerender = rerender;
    }
    return;
  }
  if (!force && financeUi.invoiceState !== "idle") return;
  const generation = ++invoiceLoadGeneration;
  const read = { scope, generation, rerender };
  activeInvoiceRead = read;
  const current = () => financeScopeCurrent(scope) && invoiceLoadGeneration === generation;
  financeUi.invoiceState = "loading";
  financeUi.invoiceError = "";
  rerender();
  try {
    const snapshot = await readSavedInvoiceSnapshot(tenant, current);
    if (!snapshot || !current()) return;
    applySavedInvoiceRows(snapshot.rows, snapshot.version);
    const openedIndex = filteredSavedInvoices().findIndex(row => row.id === financeUi.openInvoiceId);
    financeUi.invoicePage = Math.floor(Math.max(0, openedIndex) / 20);
  } catch (error) {
    if (!current()) return;
    if ([401, 403].includes(error.status)) forgetDeniedFinance();
    financeUi.invoiceState = "error";
    financeUi.invoices = null;
    financeUi.invoiceError = error instanceof Error && /^(Saved invoices|Current workspace access|The saved invoice)/u.test(error.message)
      ? error.message : "Saved invoices are unavailable. Retry to check them.";
  } finally {
    if (activeInvoiceRead === read) activeInvoiceRead = null;
    if (current()) read.rerender();
  }
}
function forgetDeniedFinance() {
  closeFinanceExpense();
  closeFinanceExpenseLink();
  closeInvoiceDraft();
  closeInvoiceProjectLink();
  discardInvoiceOriginal();
  interruptInvoicePayment();
  financeUi.invoicePaymentDraft = null;
  discardInvoiceVoid();
  Object.assign(financeUi, {
    state: "error", denied: true, invoices: null, invoiceVersion: 0, invoiceIssueDraft: null, invoiceState: "error",
    invoiceError: "Current workspace access is required to read saved invoices.",
    invoiceNotice: "", invoiceSearch: "", invoiceStatus: "all", invoiceAge: "all", openInvoiceId: "", collectionLedger: null, manualDraft: null, pendingTransaction: null,
    pendingImport: null, connectors: null, receiptDraft: null, receipts: new Map(), paymentTransactions: new Map(), invoiceMatchDraft: null,
  });
}

function financePayload(payload,tenant) {
  const doc=payload?.document;
  if(payload?.ok!==true||payload.tenant_id!==tenant||!doc||doc.tenantId!==tenant||!Number.isSafeInteger(doc.version)||doc.version<0||!Array.isArray(doc.transactions)||!doc.transactions.every(row=>row&&row.tenantId===tenant&&Number.isSafeInteger(row.amountMinor)&&typeof row.testMode==="boolean"&&typeof row.description==="string"&&typeof row.date==="string"&&Number.isFinite(Date.parse(row.date))))throw new Error("Saved accounting records could not be verified. Refresh before continuing.");
  return doc;
}

let activeAccountingExport = null;

function closeAccountingExport() {
  activeAccountingExport?.({ restoreFocus: false });
  activeAccountingExport = null;
}

for (const event of ["pf:business-switch-start", "pf:session-change", "hashchange", "pagehide"]) {
  globalThis.window?.addEventListener?.(event, closeAccountingExport);
}

function mountAccountingArchive({ document, tenant, today, project, isCurrent, restoreFocus, loadRecords }) {
  closeAccountingExport();
  activeAccountingExport = openAccountingExportDialog({
    document, today, project, isCurrent, restoreFocus,
    businessLabel: wsName(tenant),
    onClose: () => { activeAccountingExport = null; },
    async runExport({ from, through, signal, onProgress }) {
      const checkScope = () => {
        signal.throwIfAborted();
        if (!isCurrent()) throw new Error("The active workspace changed. Open Export records again.");
      };
      checkScope();
      onProgress("Checking saved transactions and invoices…");
      const { verify, ...records } = await loadRecords({ signal, checkScope, through });
      checkScope();
      const { entries, receipts, originals } = planAccountingExport({ tenantId: tenant, from, through, ...records });
      const bytes = entries.reduce((size, entry) => size + entry.bytes.length, 0)
        + receipts.reduce((size, file) => size + file.receipt.attachment.byteLength, 0)
        + originals.reduce((size, file) => size + file.attachment.byteLength, 0);
      if (bytes > 200 * 1024 * 1024 || receipts.length + originals.length + entries.length > 0xfffe) {
        throw new Error("This download is too large. Choose a shorter date range.");
      }
      for (const [index, file] of receipts.entries()) {
        checkScope();
        onProgress("Reading receipt " + (index + 1) + " of " + receipts.length + "…");
        const blob = await readFinanceReceiptFile(file.transactionId, file.receipt, tenant, { signal });
        checkScope();
        entries.push({ name: file.name, bytes: new Uint8Array(await blob.arrayBuffer()) });
      }
      for (const [index, file] of originals.entries()) {
        checkScope();
        onProgress("Reading original invoice " + (index + 1) + " of " + originals.length + "…");
        const blob = await readInvoiceOriginalFile(file.invoiceId, file.attachment, tenant, { signal });
        checkScope();
        entries.push({ name: file.name, bytes: new Uint8Array(await blob.arrayBuffer()) });
      }
      checkScope();
      if (verify) {
        onProgress("Verifying current job records…");
        await verify();
        checkScope();
      }
      onProgress("Preparing ZIP…");
      const zip = buildStoredZip(entries);
      const tenantName = tenant.replace(/[^A-Za-z0-9_-]+/gu, "-").slice(0, 80);
      const scopeName = project ? "-job-" + project.id : "";
      const dates = from === null ? "through-" + through : from + "-to-" + through;
      downloadFinanceBlob(document, zip, tenantName + scopeName + "-accounting-" + dates + ".zip");
    },
  });
  return activeAccountingExport;
}

function startAccountingExport(button, scope, today) {
  if (!canCreateInvoice(scope) || financeUi.state !== "ready") return;
  const tenant = currentTenantId();
  const document = button.ownerDocument;
  const route = window.location.hash;
  const selector = "[data-act='accounting-export']";
  const isCurrent = () => canCreateInvoice(scope) && financeUi.state === "ready"
    && window.location.hash === route && Boolean(document.querySelector(selector));
  mountAccountingArchive({
    document, tenant, today, isCurrent,
    restoreFocus: () => document.querySelector(selector)?.focus({ preventScroll: true }),
    async loadRecords({ signal, checkScope }) {
      const [ledgerResult, invoiceResult] = await Promise.all([loadFinanceLedger({ signal }), loadInvoices({ signal })]);
      checkScope();
      return { ledger: financePayload(ledgerResult, tenant), invoices: savedInvoiceView(invoiceResult, tenant) };
    },
  });
}

export function openProjectAccountingExport({ document, project, today, isCurrent: projectIsCurrent, restoreFocus }) {
  const tenant = currentTenantId();
  if (tenant !== "client-chicagoshots" || !isInvoiceProjectId(project?.id) ||
      typeof project.title !== "string" || !project.title.trim()) return;
  const scope = financeScopeKey();
  const isCurrent = () => projectIsCurrent() && financeScopeKey() === scope && financeServerAvailable() && financeManager();
  if (!isCurrent()) return;
  const path = "/api/business-workspaces/chicagoshots/projects/" + encodeURIComponent(project.id) + "/accounting-export";

  return mountAccountingArchive({
    document, tenant, today, project, isCurrent, restoreFocus,
    async loadRecords({ signal, checkScope, through }) {
      async function read() {
        checkScope();
        let evidence;
        try { evidence = await invoiceDirectoryRead(path, tenant, signal); }
        catch {
          checkScope();
          throw new Error("Saved job accounting records could not be verified. Try again.");
        }
        checkScope();
        const asOf = new Date(evidence.as_of);
        if (evidence.tenant_id !== tenant || evidence.project?.id !== project.id ||
            typeof evidence.project.title !== "string" || !evidence.project.title.trim() ||
            !/^[a-f0-9]{64}$/u.test(evidence.export_revision || "") ||
            typeof evidence.as_of !== "string" || !Number.isFinite(asOf.getTime()) ||
            asOf.toISOString() !== evidence.as_of || invoiceIssuanceToday(asOf) !== evidence.today ||
            !validInvoiceIssuedOn(through, evidence.today)) {
          throw new Error("The job, date range, or accounting records could not be verified.");
        }
        if (!Array.isArray(evidence.invoices) || evidence.invoices.some(row => row?.projectId !== project.id)) {
          throw new Error("The saved invoices could not be verified for this job.");
        }
        return { ...evidence, asOf };
      }
      const evidence = await read();
      return {
        project: evidence.project, asOf: evidence.asOf, ledger: evidence.document, invoices: evidence.invoices,
        async verify() {
          const current = await read();
          if (current.export_revision !== evidence.export_revision) {
            throw new Error("This job’s invoices, payments, or costs changed during export. Try again for the current records.");
          }
        },
      };
    },
  });
}

function closeFinanceExpense() {
  const draft = financeUi.expenseDraft;
  financeUi.expenseDraft = null;
  draft?.observer?.disconnect();
  draft?.controller?.abort();
  draft?.projectsController?.abort();
}

function makeFinanceExpenseDraft(currency, today, projectIntent) {
  return {
    description: "", amount: "", currency, spent_on: today, category: "Uncategorized",
    account: "", project_id: projectIntent?.projectId || "", receipt_reference: "", attachmentFile: null, fileError: "", error: "",
    projects: [], projectsState: currentTenantId() === "client-chicagoshots" ? "loading" : "",
    busy: false, attempt: null, controller: null, projectsController: null, mount: null, observer: null,
    ...(projectIntent ? { pinnedProjectId: projectIntent.projectId, projectIntent } : {}),
  };
}

function watchAccountingEditorMount(draft, mount, onChange) {
  if (draft.mount === mount) return;
  draft.observer?.disconnect();
  draft.mount = mount;
  draft.observer = new MutationObserver(onChange);
  draft.observer.observe(mount.ownerDocument.body, { childList: true, subtree: true });
}

function watchFinanceExpenseMount(draft, mount, scope) {
  watchAccountingEditorMount(draft, mount, () => {
    if (financeUi.expenseDraft !== draft) return;
    if (!financeScopeCurrent(scope)) closeFinanceExpense();
    else if (!mount.isConnected) leaveFinanceExpenseRoute();
  });
}

function closeFinanceExpenseLink() {
  const draft = financeUi.expenseLinkDraft;
  financeUi.expenseLinkDraft = null;
  draft?.observer?.disconnect();
  draft?.controller?.abort();
  draft?.projectsController?.abort();
}

function leaveFinanceExpenseLinkRoute() {
  const draft = financeUi.expenseLinkDraft;
  if (!draft?.attempt) {
    closeFinanceExpenseLink();
    return;
  }
  draft.observer?.disconnect();
  draft.mount = null;
  draft.projectsController?.abort();
  draft.projectsController = null;
  draft.controller?.abort();
  draft.controller = null;
  draft.busy = false;
  draft.error = "The change could not be confirmed. Retry the original change.";
}

function watchFinanceExpenseLinkMount(draft, mount, scope) {
  watchAccountingEditorMount(draft, mount, () => {
    if (financeUi.expenseLinkDraft !== draft) return;
    if (!financeScopeCurrent(scope)) closeFinanceExpenseLink();
    else if (!mount.isConnected) leaveFinanceExpenseLinkRoute();
  });
}

function leaveFinanceExpenseRoute() {
  const draft = financeUi.expenseDraft;
  if (!draft?.attempt) {
    closeFinanceExpense();
    return;
  }
  draft.observer?.disconnect();
  draft.observer = null;
  draft.mount = null;
  draft.projectsController?.abort();
  draft.projectsController = null;
  draft.controller?.abort();
  draft.controller = null;
  draft.busy = false;
  draft.error = "The save could not be confirmed. Retry the original expense to check it.";
}

for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) {
  globalThis.window?.addEventListener?.(event, closeFinanceExpense);
  globalThis.window?.addEventListener?.(event, closeFinanceExpenseLink);
}
globalThis.window?.addEventListener?.("hashchange", leaveFinanceExpenseRoute);
globalThis.window?.addEventListener?.("hashchange", leaveFinanceExpenseLinkRoute);

function interruptInvoicePayment() {
  const draft = financeUi.invoicePaymentDraft;
  if (!draft?.controller) return;
  draft.controller.abort();
  draft.controller = null;
  draft.busy = false;
  if (draft.attempt) draft.error = "The save could not be confirmed. Retry the original payment to check it.";
}

for (const event of ["pf:business-switch-start", "pf:session-change", "hashchange", "pagehide"]) {
  globalThis.window?.addEventListener?.(event, interruptInvoicePayment);
}

function interruptInvoiceVoid() {
  const draft = financeUi.invoiceVoidDraft;
  if (!draft) return;
  draft.observer?.disconnect();
  draft.observer = null;
  draft.controller?.abort();
  draft.controller = null;
  draft.busy = false;
  if (draft.attempt) draft.error = "The save could not be confirmed. Retry the original void.";
  else financeUi.invoiceVoidDraft = null;
}

function discardInvoiceVoid() {
  interruptInvoiceVoid();
  financeUi.invoiceVoidDraft = null;
}

for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) {
  globalThis.window?.addEventListener?.(event, discardInvoiceVoid);
}
globalThis.window?.addEventListener?.("hashchange", interruptInvoiceVoid);

function interruptInvoiceOriginal() {
  const draft = invoiceOriginalDraft;
  if (!draft) return;
  draft.observer?.disconnect();
  draft.observer = null;
  draft.mount = null;
  draft.controller?.abort();
  draft.controller = null;
  draft.busy = false;
  if (draft.attempt) draft.error = "The save could not be confirmed. Retry the original change.";
  else invoiceOriginalDraft = null;
}

function discardInvoiceOriginal() {
  interruptInvoiceOriginal();
  invoiceOriginalDraft = null;
}

for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) {
  globalThis.window?.addEventListener?.(event, discardInvoiceOriginal);
}
globalThis.window?.addEventListener?.("hashchange", interruptInvoiceOriginal);

function canManageInvoiceOriginal(invoice, scope) {
  const tenant = currentTenantId();
  return tenant === "client-chicagoshots" && invoice?.tenantId === tenant && Boolean(invoice.id) &&
    canCreateInvoice(scope) && canManageActiveOrg();
}

function sameInvoiceOriginal(first, second) {
  if (!first || !second) return !first && !second;
  return first.fileName === second.fileName && first.mediaType === second.mediaType &&
    first.byteLength === second.byteLength && first.sha256 === second.sha256;
}

function invoiceOriginalMarkup(invoice, scope) {
  if (!canManageInvoiceOriginal(invoice, scope)) return "";
  const id = esc(invoice.id);
  const original = financeReceiptAttachmentView(invoice.originalAttachment);
  const draft = invoiceOriginalDraft?.id === invoice.id ? invoiceOriginalDraft : null;
  if (!draft) return `<div class="finance-toolbar" aria-label="Original invoice">
    <button type="button" class="btn btn-quiet" data-act="invoice-original-select" data-id="${id}" ${invoiceOriginalDraft ? "disabled" : ""}>${original ? "Replace original" : "Attach original"}</button>
    ${original ? `<button type="button" class="btn btn-quiet" data-act="invoice-original-download" data-id="${id}"
      aria-label="Download original ${esc(original.fileName)}">Download original</button>
      <button type="button" class="btn btn-quiet" data-act="invoice-original-remove" data-id="${id}" ${invoiceOriginalDraft ? "disabled" : ""}>Remove original</button>` : ""}
  </div>${original ? `<p class="ws-note">Original file · ${esc(original.fileName)}</p>` : ""}`;

  const selected = draft.file || draft.attempt?.metadata;
  const disabled = draft.busy ? "disabled" : "";
  return `<section class="finance-expense" aria-label="Original invoice file" data-invoice-original-editor="${id}">
    <h4>${draft.remove ? "Remove original invoice?" : original ? "Replace original invoice" : "Attach original invoice"}</h4>
    ${draft.remove ? `<p class="ws-note">Remove ${esc(original?.fileName || draft.previous?.fileName)} from this invoice?</p>` :
      `<p class="ws-note">${selected ? esc(selected.name || selected.fileName) : "PDF, JPEG, PNG, or WebP up to 5 MiB."}</p>
       <input hidden aria-hidden="true" type="file" data-invoice-original-file="${id}" accept=".pdf,.jpg,.jpeg,.png,.webp"
         ${draft.busy || draft.attempt ? "disabled" : ""}>`}
    ${draft.error ? `<p role="alert">${esc(draft.error)}</p>` : ""}
    <div class="finance-toolbar">
      ${draft.remove || draft.attempt ? "" : `<button type="button" class="btn btn-quiet" data-act="invoice-original-browse" data-id="${id}" ${disabled}>${draft.file ? "Change file" : "Choose file"}</button>`}
      <button type="button" class="btn btn-primary" data-act="invoice-original-save" data-id="${id}"
        ${disabled || (!draft.attempt && !draft.remove && !draft.file ? "disabled" : "")}>${draft.busy ? "Saving…" : draft.attempt ? "Retry original change" : draft.remove ? "Remove original" : "Save original"}</button>
      <button type="button" class="btn btn-quiet" data-act="invoice-original-cancel" data-id="${id}" ${disabled}>${draft.attempt ? "Check saved invoice" : "Cancel"}</button>
    </div>
  </section>`;
}

function financeReceiptView(receipt) {
  if (!receipt || typeof receipt.id !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(receipt.id)) return null;
  if (typeof receipt.reference !== "string" || !receipt.reference.trim() || receipt.reference.length > 200) return null;
  const url = financeReceiptLink(receipt.url);
  if (receipt.url !== null && !url) return null;
  const attachment = financeReceiptAttachmentView(receipt.attachment);
  return { id: receipt.id, reference: receipt.reference, url, ...(attachment ? { attachment } : {}) };
}

function downloadFinanceBlob(document, blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  try { link.click(); } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}

async function downloadFinanceReceipt(button, transactionId, receipt, tenant, current) {
  if (!receipt?.attachment || receipt.id !== button.dataset.receiptId || button.disabled || !button.isConnected || !current()) return;
  button.disabled = true;
  try {
    const blob = await readFinanceReceiptFile(transactionId, receipt, tenant);
    if (!button.isConnected || !current()) return;
    downloadFinanceBlob(button.ownerDocument, blob, receipt.attachment.fileName);
  } finally {
    if (button.isConnected) button.disabled = false;
  }
}
async function loadFinanceConnections(tenant,scope) {
  try {
    const token=session.token(),account=session.get()||{},response=await fetch("/api/connections/status?tenant_id="+encodeURIComponent(tenant),{cache:"no-store",headers:{...(token?{Authorization:"Bearer "+token}:{}),...(account.sessionId?{"x-phantomforce-session":account.sessionId}:{})}});
    if(!financeScopeCurrent(scope))return;
    const payload=await response.json();if(!financeScopeCurrent(scope))return;
    if(!response.ok||payload?.ok!==true||payload.tenant_id!==tenant||!Array.isArray(payload.connectors))throw new Error();
    financeUi.connectors=payload.connectors.filter(row=>["finance-bank","finance-card"].includes(row?.id)&&["available","connected","configuration_required"].includes(row.state)).map(row=>({id:row.id,state:row.state}));
  } catch { if(financeScopeCurrent(scope))financeUi.connectors=null; }
}

async function requestAccountingConnection(id,scope) {
  const connectorId = id === "card" ? "finance-card" : "finance-bank";
  const token = session.token();
  const sessionId = session.get()?.sessionId || "";
  const response = await fetch("/api/connections/start", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(sessionId ? { "x-phantomforce-session": sessionId } : {}) },
    body: JSON.stringify({ tenant_id: currentTenantId(), connector_id: connectorId }),
  });
  const payload = await response.json().catch(() => ({}));
  if(!financeScopeCurrent(scope)||!financeManager())throw new Error("The workspace or sign-in changed. Reopen accounting.");
  if (!response.ok) throw new Error(typeof payload?.error === "string" ? payload.error : `Connection request failed (${response.status}).`);
  if(payload.tenant_id!==currentTenantId())throw new Error("The account connection could not be verified.");
  if (payload.authorizationUrl) {const url=new URL(payload.authorizationUrl);if(url.protocol!=="https:"||url.username||url.password)throw new Error("The secure sign-in link could not be verified.");window.open(url.href, "_blank", "noopener,noreferrer");}
  return payload;
}

function applyServerFinanceDocument(document, ws) {
  if (!document || !Array.isArray(document.transactions) || document.version < financeUi.ledgerVersion) return;
  const proof = financeUi.collectionLedger;
  const proofVersion = proof?.state === "ready" ? proof.version : financeUi.ledgerVersion;
  if (proof && proofVersion < document.version) financeUi.collectionLedger = null;
  financeUi.ledgerVersion = document.version;
  const finance = store.state.finance;
  financeUi.receipts = new Map(document.transactions.filter(row => !row.voidedAt && !row.testMode && row.receipt)
    .map(row => [row.id, financeReceiptView(row.receipt)]).filter(([, receipt]) => receipt));
  financeUi.paymentTransactions = new Map(document.transactions
    .filter(row => !row.voidedAt && !row.testMode && typeof row.id === "string" && row.id)
    .map(row => [row.id, { ...row, receipt: financeUi.receipts.get(row.id) ?? null, invoiceMatch: invoicePaymentMatchView(row.invoiceMatch) }]));
  const authoritative = document.transactions
    .filter((transaction) => !transaction.voidedAt && !transaction.testMode)
    .map((transaction) => ({
      id: transaction.id,
      ws,
      date: financeDate(transaction.date),
      description: String(transaction.description || "Transaction").slice(0, 160),
      amount: Number(transaction.amountMinor) / 100,
      currency: /^[A-Z]{3}$/u.test(transaction.currency) ? transaction.currency : "USD",
      category: FINANCE_CATEGORIES.includes(transaction.category) ? transaction.category : "Uncategorized",
      account: String(transaction.account || "Manual ledger").slice(0, 80),
      source: transaction.source || "manual",
      externalId: transaction.sourceReference || `server:${transaction.id}`,
      notes: "",
      createdAt: transaction.createdAt || new Date().toISOString(),
      reconciliationStatus: transaction.reconciliationStatus || "unreconciled",
      serverAuthoritative: true,
    }))
    .filter((transaction) => Number.isFinite(transaction.amount) && transaction.amount !== 0);
  finance.transactions = [
    ...(finance.transactions || []).filter((transaction) => transaction.ws !== ws),
    ...authoritative,
  ];
  const accountNames = [...new Set(authoritative.map((transaction) => transaction.account))];
  finance.accounts = [
    ...(finance.accounts || []).filter((account) => account.ws !== ws),
    ...accountNames.map((name) => ({
      id: `server-account:${ws}:${name}`,
      ws,
      name,
      type: "ledger",
      institution: "",
      status: "ready",
      lastSync: document.updatedAt || null,
    })),
  ];
  financeUi.serverSummary = document.summary || null;
  store.save();
}

function legacyFinanceTransactions(ws) {
  return (store.state.finance?.transactions || [])
    .filter((transaction) => transaction.ws === ws && !transaction.serverAuthoritative && Number(transaction.amount))
    .map((transaction) => ({
      date: financeDate(transaction.date),
      description: transaction.description,
      amountMinor: Math.round(Number(transaction.amount) * 100),
      currency: transaction.currency || "USD",
      category: transaction.category,
      account: transaction.account,
      sourceReference: transaction.externalId || `legacy:${transaction.id}`,
      testMode: false,
    }));
}

function focusSavedTransaction(host, id) {
  const row = [...host.querySelectorAll("[data-finance-transaction]")].find(item => item.dataset.financeTransaction === id);
  if (!row) return false;
  row.tabIndex = -1;
  row.focus();
  return true;
}

export function openSavedExpenseRecord(expected, { host, rerender, isCurrent } = {}) {
  const tenant = currentTenantId();
  const mount = host?.closest("[data-workspace-page-body], [data-overlay-body]");
  if (!mount?.isConnected || !isCurrent?.() || tenant !== "client-chicagoshots" ||
      !canManageActiveOrg() || !financeServerAvailable()) return "unavailable";
  const scope = ensureFinanceScope();
  const lease = { state: "checking", message: "Checking the saved expense…" };
  expenseReviews.set(mount, lease);
  const current = () => mount.isConnected && isCurrent() && financeScopeCurrent(scope) &&
    canManageActiveOrg() && expenseReviews.get(mount) === lease;
  const generation = ++ledgerLoadGeneration;
  financeUi.loadingTenant = "";

  async function checkSavedExpense() {
    if (!current()) return;
    await rerender();
    if (!current()) return;
    let id;
    try {
      const payload = await loadFinanceLedger({ verifyExpenses: true });
      if (!current() || generation !== ledgerLoadGeneration) return;
      const document = financePayload(payload, tenant);
      if (payload.expense_evidence_verified !== true || document.version < financeUi.ledgerVersion) {
        throw new Error("Saved expense evidence is unavailable.");
      }
      const matches = document.transactions.filter(item => item.id === expected?.id);
      const row = matches.length === 1 ? matches[0] : null;
      const verified = row && row.testMode === false && row.voidedAt === null && !row.invoiceMatch &&
        row.amountMinor < 0 && row.amountMinor === -expected.amountMinor &&
        row.date === expected.date && row.currency === expected.currency &&
        row.category === expected.category && row.description === expected.description;

      applyServerFinanceDocument(document, currentWs());
      financeUi.loadedTenant = tenant;
      financeUi.state = "ready";
      financeUi.denied = false;
      financeUi.notice = "";
      const position = verified ? moneyView().transactions.filter(item => item.currency === row.currency)
        .findIndex(item => item.id === row.id) : -1;
      if (position >= 0) {
        financeUi.currency = row.currency;
        financeUi.txFilter = "all";
        financeUi.txPage = Math.floor(position / savedTransactionPageSize);
        lease.state = "ready";
        lease.message = "";
        id = row.id;
      } else {
        lease.state = "error";
        lease.message = "This expense changed or is no longer available. Refresh Billing activity and try again.";
      }
    } catch (error) {
      if (!current() || generation !== ledgerLoadGeneration) return;
      if ([401, 403].includes(error?.status)) forgetDeniedFinance();
      financeUi.state = "error";
      financeUi.notice = "";
      lease.state = "error";
      lease.message = "The saved expense could not be verified. Refresh Billing activity and try again.";
    }
    await rerender();
    if (!current() || generation !== ledgerLoadGeneration) return;
    if (!id || !focusSavedTransaction(mount, id)) {
      const notice = mount.querySelector("[data-finance-expense-review-notice]") || mount.querySelector("[data-finance-receipts]");
      notice?.focus();
    }
  }

  queueMicrotask(() => void checkSavedExpense());
  return "checking";
}

async function loadAuthoritativeFinance(ws, rerender, { migrateLegacy = true, deferLegacy = false } = {}) {
  const scope=ensureFinanceScope(),tenant = currentTenantId();
  if (!financeServerAvailable() || financeUi.loadingTenant === tenant || financeUi.loadedTenant === tenant) return;
  const generation = ++ledgerLoadGeneration;
  const current = () => financeScopeCurrent(scope) && generation === ledgerLoadGeneration;
  financeUi.loadingTenant = tenant;
  financeUi.state = "loading";
  financeUi.notice = "Loading saved accounting records…";
  rerender();
  try {
    const reads=await Promise.allSettled([loadFinanceLedger(),loadFinanceConnections(tenant,scope)]);
    if(!current())return;
    if(reads[0].status!=="fulfilled")throw reads[0].reason;
    let payload=reads[0].value;financePayload(payload,tenant);
    const legacy = migrateLegacy ? legacyFinanceTransactions(ws) : [];
    if (payload.document.transactions.length === 0 && legacy.length && financeManager()) {
      if (deferLegacy) {
        financeUi.state = "error";
        financeUi.notice = "Refresh the ledger to sync this browser’s existing transactions.";
        return;
      }
      const key = await financeContentKey(JSON.stringify(legacy));
      if(!current()||!financeManager())return;
      payload = await importServerFinanceLedger({
        idempotencyKey: `legacy-browser:${key}`,
        sourceName: "Browser-ledger migration",
        transactions: legacy,
      });
      if(!current())return;financePayload(payload,tenant);
      financeUi.notice = `Saved ${payload.batch?.created || 0} existing browser record${payload.batch?.created === 1 ? "" : "s"} in the server ledger.`;
    } else {
      financeUi.notice = "Saved ledger records are synchronized.";
    }
    applyServerFinanceDocument(payload.document, ws);
    financeUi.state="ready";
    if(financeUi.pendingTransaction&&payload.document.transactions.some(row=>row.sourceReference===financeUi.pendingTransaction.transaction.sourceReference)){financeUi.pendingTransaction=null;financeUi.manualDraft=null;financeUi.notice="The original transaction is saved in the current ledger.";}
  } catch (error) {
    if(!current())return;
    financeUi.state="error";financeUi.serverSummary=null;
    financeUi.notice = error instanceof Error ? error.message : "The saved ledger could not be loaded.";
  } finally {
    if(current()){financeUi.loadedTenant = tenant;financeUi.loadingTenant = "";rerender();}
  }
}

const transactionFilters = [["all", "All transactions"], ["review", "Awaiting reconciliation"], ["with-receipt", "With receipt"], ["missing-receipt", "Missing receipt"]];
const emptyTransactionFilters = {
  review: "No entries awaiting reconciliation.",
  "with-receipt": "No receipt references in this currency.",
  "missing-receipt": "No entries missing a receipt reference in this currency.",
};

function receiptEditorMarkup(draft, canWrite, busy) {
  if (!draft) return "";
  const selectedName = draft.attachmentFile?.name;
  const savedName = draft.attachment?.fileName;
  return `<form class="finance-entry finance-receipt-editor" data-finance-receipt-form aria-labelledby="finance-receipt-title" aria-busy="${busy}">
    <p id="finance-receipt-title"><strong>${draft.receiptId ? "Edit receipt" : "Add receipt"}</strong> · ${esc(draft.description)}</p>
    <label><span>Receipt reference</span><input id="finance-receipt-reference" name="reference" maxlength="200" placeholder="Receipt number or file name" value="${esc(draft.reference)}" ${busy ? "disabled" : ""} /></label>
    <label><span>Receipt link (optional)</span><input name="url" type="url" maxlength="2048" placeholder="https://" value="${esc(draft.url)}" ${busy ? "disabled" : ""} /></label>
    <div class="finance-receipt-file">
      <label><span>Receipt file (optional)</span>
        <input name="receipt_attachment" data-finance-receipt-file-input type="file"
          accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp"
          aria-describedby="finance-receipt-file-help" ${busy ? "disabled" : ""} />
      </label>
      <p class="ws-note" id="finance-receipt-file-help">PDF, JPEG, PNG or WebP, up to 5 MiB.</p>
      ${savedName ? `<p class="ws-note" data-finance-receipt-saved-file>Saved file · ${esc(savedName)}</p>` : ""}
      <div class="finance-receipt-file-selection">
        <p class="ws-note" data-finance-receipt-file-selection>${selectedName ? `Selected file · ${esc(selectedName)}` : ""}</p>
        ${selectedName ? `<button type="button" class="btn btn-quiet" data-act="receipt-clear-file" data-finance-receipt-clear-file ${busy ? "disabled" : ""}>Clear selection</button>` : ""}
      </div>
      ${savedName ? `<label class="finance-receipt-remove-file">
        <input type="checkbox" name="removeAttachment" data-finance-receipt-remove-file ${draft.removeAttachment ? "checked" : ""} ${busy || selectedName ? "disabled" : ""} />
        Remove saved file
      </label>` : ""}
    </div>
    ${draft.error ? `<p role="alert">${esc(draft.error)}</p>` : ""}
    <div class="finance-toolbar">
      <button type="submit" class="btn" ${!canWrite ? "disabled" : ""}>${busy ? "Saving…" : "Save receipt"}</button>
      <button type="button" class="btn btn-quiet" data-act="receipt-cancel" ${busy ? "disabled" : ""}>Cancel</button>
    </div>
  </form>`;
}

function renderMoney(el, rerender, { expenseReview = false, projectExpenseDraft, reviewDocumentInvoice = false, onLogCompletedWork, onOpenInvoiceProject } = {}) {
  const scope=ensureFinanceScope();
  const expenseMount = el.closest("[data-workspace-page-body], [data-overlay-body]") || el.parentElement;
  if (financeUi.expenseDraft?.mount && financeUi.expenseDraft.mount !== expenseMount) leaveFinanceExpenseRoute();
  if (financeUi.expenseDraft && canCreateInvoice(scope)) watchFinanceExpenseMount(financeUi.expenseDraft, expenseMount, scope);
  if (financeUi.expenseLinkDraft && canCreateInvoice(scope)) watchFinanceExpenseLinkMount(financeUi.expenseLinkDraft, expenseMount, scope);
  const tenant = currentTenantId();
  const isChicagoShots = tenant === "client-chicagoshots";
  const m = moneyView();
  const ws = currentWs() === "phantomforce" ? "phantomforce" : currentWs();
  const serverBacked = financeServerAvailable();
  const review = expenseReview && expenseReviews.get(expenseMount);
  const checkingExpense = review?.state === "checking";
  const ledgerState = checkingExpense ? "loading" : financeUi.state;
  const readOnly = !financeManager(),verified=serverBacked&&ledgerState==="ready"&&!financeUi.denied,canWrite=verified&&!readOnly&&!financeUi.busy;
  const ledger = verified ? m.transactions : [];
  const invoiceReady = financeUi.invoiceState === "ready" && !financeUi.denied;
  const invoices = invoiceReady ? financeUi.invoices : null;
  const currencies = [...new Set(["USD", ...ledger.map(row => row.currency || "USD"), ...(invoices || []).map(row => row.currency)])].sort();
  const currency = currencies.includes(financeUi.currency) ? financeUi.currency : "USD";
  const payments = invoicePaymentViews(invoices, verified ? [...financeUi.paymentTransactions.values()] : null);
  const overview = projectFinanceOverview(ledger, invoices, currency, undefined, payments);
  const currentJobExpense = intent => isChicagoShots && canCreateInvoice(scope) && canManageActiveOrg() &&
    typeof intent?.projectId === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(intent.projectId) &&
    intent.isCurrent?.() === true;
  const jobExpensePending = projectExpenseDraft?.consumed === false && currentJobExpense(projectExpenseDraft);
  let openedJobExpense = null;
  if (jobExpensePending && canWrite && !financeUi.expenseDraft) {
    openedJobExpense = makeFinanceExpenseDraft(currency, overview.today, projectExpenseDraft);
    financeUi.expenseDraft = openedJobExpense;
    projectExpenseDraft.consumed = true;
    watchFinanceExpenseMount(openedJobExpense, expenseMount, scope);
  }
  const waitingForEarlierExpense = jobExpensePending && financeUi.expenseDraft && !openedJobExpense;
  const canStartExpense = draft => !waitingForEarlierExpense &&
    (!draft?.pinnedProjectId || currentJobExpense(draft.projectIntent));
  const jobExpenseNotice = waitingForEarlierExpense
    ? financeUi.expenseDraft.attempt
      ? "Retry the earlier expense to confirm its save before recording one for this job."
      : "Cancel the open expense to record one for this job."
    : jobExpensePending && !openedJobExpense && !canWrite
      ? "The saved ledger must be available to record this job expense." : "";
  const collectionBalances = savedCollectionBalances();
  const openBalanceActive = financeUi.invoiceStatus === "open-balance";
  const openReceivables = collectionBalances.receivables;
  const invoicePaymentsForView = openBalanceActive ? openReceivables?.payments : payments;
  const overviewBalance = openBalanceActive
    ? (openReceivables ? overdueAmount(openReceivables.totals.get(currency) ?? 0, currency) : "—")
    : (invoiceReady ? invoiceAmount(overview.receivable, currency) : "—");
  const overviewBalanceNote = openBalanceActive
    ? (openReceivables ? "After matched payments" : "Balances awaiting verification")
    : (invoiceReady ? overview.overdueCount + (overview.paymentsKnown ? " past due · after matched payments" : " past due · saved invoice status") : "Saved invoices unavailable");
  const inCurrency = ledger.filter(row => (row.currency || "USD") === currency);
  const filtered = inCurrency.filter(row => {
    switch (financeUi.txFilter) {
      case "review": return row.reconciliationStatus !== "reconciled";
      case "with-receipt": return financeUi.receipts.has(row.id);
      case "missing-receipt": return !financeUi.receipts.has(row.id);
      case "unassigned-expenses": {
        const transaction = financeUi.paymentTransactions.get(row.id);
        return canLinkExpenseProject(transaction, tenant, overview.today) && !transaction.projectId;
      }
      default: return true;
    }
  });
  const availableTransactionFilters = isChicagoShots
    ? [...transactionFilters, ["unassigned-expenses", "Unassigned expenses"]] : transactionFilters;
  const pageSize = savedTransactionPageSize;
  const page = Math.min(financeUi.txPage, Math.max(0, Math.ceil(filtered.length / pageSize) - 1));
  const recent = filtered.slice(page * pageSize, (page + 1) * pageSize);
  const draft=financeUi.manualDraft||{date:overview.today,description:"",direction:"income",amount:"",currency,category:"Uncategorized",account:""};
  el.innerHTML = `
    <section class="finance-shell">
      <div class="finance-toolbar ws-toolbar">
        <span class="finance-authority ${verified ? "is-live" : "is-local"}">${verified ? "Saved ledger loaded" : serverBacked ? ledgerState==="loading"?"Checking saved ledger":"Saved ledger unavailable" : "Sign in to load saved accounting records"}</span>
        ${financeUi.notice && financeUi.notice !== "Saved ledger records are synchronized." ? `<span class="finance-notice" role="status">${esc(financeUi.notice)}</span>` : ""}
        ${serverBacked ? `<button class="btn btn-quiet" type="button" data-act="finance-refresh" ${ledgerState==="loading"||financeUi.busy?"disabled":""}>${financeUi.state==="error"?"Retry saved ledger":"Refresh"}</button>` : ""}
        <button class="btn" type="button" data-act="export" aria-label="Export accounting transactions as CSV" ${!verified||financeUi.busy?"disabled":""}>Export CSV</button>
        ${!readOnly ? `<button class="btn" type="button" data-act="accounting-export" ${!verified || financeUi.busy ? "disabled" : ""}>Export records</button>` : ""}
      </div>
      <div class="finance-overview-head">
        <div><h3>Cash flow &amp; receivables</h3><p class="ws-note">Saved ledger totals through ${esc(overview.today)} · Chicago time</p></div>
        <label>Currency <select data-finance-currency aria-label="Reporting currency">${currencies.map(code => `<option ${code === currency ? "selected" : ""}>${esc(code)}</option>`).join("")}</select></label>
      </div>
      <div class="stat-row finance-stats">
        <div class="stat"><span>Net cash flow</span><b>${verified ? esc(invoiceAmount(overview.net, currency)) : "—"}</b><i>${verified ? overview.count + " recorded entries through today" : "Ledger unavailable"}</i></div>
        <div class="stat"><span>Recorded cash inflow</span><b>${verified ? esc(invoiceAmount(overview.incoming, currency)) : "—"}</b><i>Positive ledger entries</i></div>
        <div class="stat"><span>Recorded cash outflow</span><b>${verified ? esc(invoiceAmount(overview.outgoing, currency)) : "—"}</b><i>Negative ledger entries</i></div>
        <div class="stat"><span>Open invoices</span><b>${esc(overviewBalance)}</b><i>${esc(overviewBalanceNote)}</i>
          ${isChicagoShots && canCreateInvoice(scope) ? '<button type="button" class="btn btn-quiet finance-open-balance" data-act="invoice-open-balance">Review open balances</button>' : ""}</div>
      </div>
      <div class="finance-grid finance-insights">
        <section class="finance-panel"><h3>Six months of activity</h3>${verified ? cashFlowMarkup(overview, currency) : '<p class="ws-note">Refresh to verify the saved ledger.</p>'}
          <p class="ws-note">Cash flow includes saved transfers and loans. Use payment receipts to verify customer payments. Reconciliation marks an entry as reviewed.</p>
        </section>
        <section class="finance-panel finance-assistant">
          <h3>Ask Phantom about your finances</h3>
          <p class="ws-note">Review spending, prepare an invoice draft, or ask about overdue balances using the saved totals above.</p>
          <form data-finance-question><label><span>Finance question</span><textarea required maxlength="600" name="question" placeholder="What needs attention in my cash flow this month?">${esc(financeUi.question)}</textarea></label>
          <button type="submit" class="btn btn-primary">Open in PhantomBot</button></form>
        </section>
      </div>
      <details class="finance-panel finance-management" data-finance-manage ${financeUi.manageOpen || financeUi.pendingImport || financeUi.pendingTransaction ? "open" : ""}>
        <summary>Import, connect accounts, or add a transaction</summary>
        <div class="finance-grid">
        <section class="finance-panel">
          <div class="finance-panel-head">
            <h3>Accounts & imports</h3>
            <span>${verified?"Manual entry & CSV available":"Check saved ledger first"}</span>
          </div>
          <div class="finance-connectors">
            ${m.connectors.map((connector) => {const saved=financeUi.connectors?.find(row=>row.id==="finance-"+connector.id),externalReady=Boolean(saved&&["available","connected"].includes(saved.state));return `
              <article class="finance-connector finance-${esc(connector.status)}">
                <span class="finance-connector-kind">${esc(connector.type)}</span>
                <b>${esc(connector.name)}</b>
                <p>${connector.id === "manual"
                  ? verified?"Record entries or import a CSV after reviewing the source.":"Retry the saved ledger before recording or importing entries."
                  : !saved?"Connection status could not be verified. Refresh to check.":saved.state==="configuration_required"?"Secure account sign-in needs platform setup. Manual entries and CSV are separate.":"Use the provider's secure sign-in. Account authorization does not prove that transactions have synced."}</p>
                <div class="finance-connector-foot">
                  <i>${connector.id==="manual"?(verified?"Available":"Not checked"):!saved?"Status unavailable":saved.state==="configuration_required"?"Setup required":saved.state==="connected"?"Account connected":"Ready for sign-in"}</i>
                  ${connector.id === "manual"
                    ? `<label class="btn btn-quiet finance-import ${!canWrite ? "is-disabled" : ""}">Import CSV<input type="file" accept=".csv,text/csv" data-finance-import hidden ${!canWrite ? "disabled" : ""} /></label>`
                    : `<button class="btn ${saved?.state === "connected" ? "btn-quiet" : "btn-primary"}" data-act="connector" data-id="${esc(connector.id)}" type="button" ${!canWrite||!externalReady?"disabled":""}>${saved?.state === "connected" ? "Manage" : "Connect"}</button>`}
                </div>
              </article>`;}).join("")}
            ${financeUi.pendingImport?`<button type="button" class="btn btn-quiet" data-act="finance-retry-import" ${!canWrite?"disabled":""}>Retry original CSV import</button>`:""}
          </div>
        </section>

        <section class="finance-panel">
          <div class="finance-panel-head">
            <h3>Add transaction</h3>
            <span>manual record</span>
          </div>
          <form class="finance-entry" data-finance-form>
            <label><span>Date</span><input type="date" name="date" value="${esc(draft.date)}" required /></label>
            <label><span>Description</span><input type="text" name="description" value="${esc(draft.description)}" placeholder="Stripe payout, Adobe, contractor..." required /></label>
            <label><span>Direction</span><select name="direction"><option value="income"${draft.direction==="income"?" selected":""}>Cash in</option><option value="expense"${draft.direction==="expense"?" selected":""}>Cash out</option></select></label>
            <label><span>Amount</span><input type="number" name="amount" value="${esc(draft.amount)}" min="0.01" step="0.01" placeholder="0.00" required /></label>
            <label><span>Currency</span><input type="text" name="currency" value="${esc(draft.currency || "USD")}" maxlength="3" pattern="[A-Za-z]{3}" required /></label>
            <label><span>Category</span><select name="category">${financeCategoryOptions(draft.category)}</select></label>
            <label><span>Account</span><input type="text" name="account" value="${esc(draft.account)}" placeholder="Business checking / card" /></label>
            <button class="btn btn-primary" type="submit" ${!canWrite ? "disabled" : ""}>${readOnly ? "Read only" : financeUi.pendingTransaction?"Retry original transaction":"Add transaction"}</button>
            ${!verified?'<p class="ws-note">Your draft stays here. Retry the saved ledger before recording it.</p>':""}
          </form>
        </section>
        </div>
      </details>

      <section class="finance-panel" data-finance-receipts tabindex="-1" aria-labelledby="finance-transactions-title">
        <div class="finance-panel-head">
          <h3 id="finance-transactions-title">Transactions &amp; receipts</h3>
          <div class="finance-toolbar">
            <span>${verified ? filtered.length + " entries · " + currency : checkingExpense ? "Checking saved entries…" : "Saved entries unavailable"}</span>
            ${verified ? `<label>Show <select data-finance-filter aria-label="Transaction filter">${availableTransactionFilters.map(([value, label]) => `<option value="${value}" ${financeUi.txFilter === value ? "selected" : ""}>${label}</option>`).join("")}</select></label>` : ""}
            ${serverBacked && !readOnly && !financeUi.denied && !financeUi.expenseDraft && !jobExpensePending ? `<button class="btn btn-primary" type="button" data-act="finance-expense-open" ${!canWrite ? "disabled" : ""}>Record expense</button>` : ""}
          </div>
        </div>
        ${review?.message ? `<p class="ws-note" data-finance-expense-review-notice tabindex="-1" role="${review.state === "error" ? "alert" : "status"}">${esc(review.message)}</p>` : ""}
        ${jobExpenseNotice ? `<p class="ws-note" role="status" data-finance-job-expense-notice>${jobExpenseNotice}</p>` : ""}
        ${!readOnly && !financeUi.denied ? financeExpenseForm(financeUi.expenseDraft, overview.today,
          canWrite && (financeUi.expenseDraft?.attempt || canStartExpense(financeUi.expenseDraft))) : ""}
        ${!readOnly && !financeUi.denied ? expenseProjectLinkMarkup(financeUi.expenseLinkDraft, canWrite) : ""}
        ${receiptEditorMarkup(financeUi.receiptDraft, canWrite, financeUi.busy)}
        <div class="finance-table" role="table" aria-label="Business transactions">
          ${recent.map((tx) => {
            const receipt = financeUi.receipts.get(tx.id);
            const transaction = financeUi.paymentTransactions.get(tx.id);
            const project = expenseProjectView(transaction, tenant);
            const mayChangeProject = !readOnly && (canLinkExpenseProject(transaction, tenant, overview.today) ||
              (Boolean(project) && canEditExpenseProject(transaction, tenant)));
            const activeMatchDraft = financeUi.invoiceMatchDraft?.transactionId === tx.id ? financeUi.invoiceMatchDraft : null;
            return `
            <article class="finance-row ${tx.amount < 0 ? "is-out" : "is-in"}" role="row" data-finance-transaction="${esc(tx.id)}">
              <time datetime="${esc(tx.date)}">${esc(fmtDate(tx.date, { timeZone: "UTC" }))}</time>
              <div>
                <b>${esc(tx.description)}</b>
                <i>${esc(tx.account)} · ${esc(tx.category)} · ${esc(tx.source)}</i>
                ${project ? `<i>Project · <a href="#page/business-projects" data-expense-project-link="${esc(project.id)}">${esc(project.title)}</a></i>` : ""}
                ${receipt ? `<i data-finance-receipt-reference>Receipt ${esc(receipt.reference)}</i>` : ""}
                ${receipt?.url || receipt?.attachment || !readOnly ? `<div class="finance-toolbar">
                  ${receipt?.url ? `<a href="${esc(receipt.url)}" target="_blank" rel="noopener noreferrer">Open receipt link</a>` : ""}
                  ${receipt?.attachment && !readOnly ? `<button type="button" class="btn btn-quiet" data-finance-receipt-download="${esc(tx.id)}" data-receipt-id="${esc(receipt.id)}" aria-label="Download receipt ${esc(receipt.attachment.fileName)}">Download receipt</button>` : ""}
                  ${!readOnly ? `<button class="btn btn-quiet" data-act="receipt-edit" data-id="${esc(tx.id)}" type="button" ${!canWrite ? "disabled" : ""}>${receipt ? "Edit receipt" : "Add receipt"}</button>` : ""}
                  ${mayChangeProject ? `<button class="btn btn-quiet" data-act="finance-expense-link-open" data-id="${esc(tx.id)}" type="button" ${!canWrite || financeUi.expenseLinkDraft?.busy || financeUi.expenseLinkDraft?.attempt ? "disabled" : ""}>${project ? "Change project" : "Link to project"}</button>` : ""}
                </div>` : ""}
                ${renderInvoicePaymentControl({
                  transaction: financeUi.paymentTransactions.get(tx.id),
                  invoices: financeUi.invoiceVoidDraft ? invoices?.filter(row => row.id !== financeUi.invoiceVoidDraft.id) : invoices,
                  payments,
                  canManage: verified && !readOnly && (Boolean(activeMatchDraft) || (!financeUi.invoiceMatchDraft?.attempt && !financeUi.busy)),
                  editing: Boolean(activeMatchDraft),
                  selection: activeMatchDraft?.invoiceId,
                  busy: financeUi.busy && Boolean(activeMatchDraft),
                  pending: Boolean(activeMatchDraft?.attempt),
                  retryInvoiceId: activeMatchDraft?.attempt?.invoiceId,
                  error: activeMatchDraft?.error,
                })}
              </div>
              <strong>${esc(invoiceAmount(Math.round(tx.amount * 100), tx.currency || "USD"))}</strong>
              <span class="finance-reconciliation">${tx.reconciliationStatus === "reconciled" ? "Reconciled" : "Unreconciled"}</span>
              ${serverBacked && tx.reconciliationStatus !== "reconciled" && !readOnly ? `<button class="btn btn-quiet" data-act="reconcile-tx" data-id="${esc(tx.id)}" type="button">Reconcile</button>` : ""}
              ${!readOnly ? `<button class="record-x" data-act="delete-tx" data-id="${esc(tx.id)}" type="button" aria-label="Void transaction">×</button>` : ""}
            </article>`; }).join("") || (checkingExpense ? "" : empty(verified ? (financeUi.txFilter === "unassigned-expenses" ? "No unassigned expenses in this currency." :
              emptyTransactionFilters[financeUi.txFilter] || "No transactions in this currency. Import a CSV or add an entry above.") : "Saved entries are unavailable. Refresh to check the ledger."))}
        </div>
        ${filtered.length > pageSize ? `<div class="finance-toolbar"><button type="button" class="btn btn-quiet" data-act="tx-prev" ${page === 0 ? "disabled" : ""}>Previous</button><span>${page * pageSize + 1}–${page * pageSize + recent.length} of ${filtered.length}</span><button type="button" class="btn btn-quiet" data-act="tx-next" ${(page + 1) * pageSize >= filtered.length ? "disabled" : ""}>Next</button></div>` : ""}
      </section>
      ${savedInvoicesMarkup(invoicePaymentsForView, overview.today, collectionBalances, typeof onOpenInvoiceProject === "function")}
    </section>`;
  el.querySelector("[data-finance-manage]").ontoggle = event => {
    if (event.currentTarget.isConnected && financeScopeCurrent(scope)) financeUi.manageOpen = event.currentTarget.open;
  };
  el.querySelector("[data-finance-currency]").onchange = event => {
    if (!financeScopeCurrent(scope)) return;
    financeUi.currency = event.currentTarget.value;
    financeUi.txPage = 0;
    rerender();
  };
  const filter = el.querySelector("[data-finance-filter]");
  if (filter) filter.onchange = event => {
    if (!financeScopeCurrent(scope)) return;
    financeUi.txFilter = event.currentTarget.value;
    financeUi.txPage = 0;
    rerender();
  };
  const questionForm = el.querySelector("[data-finance-question]");
  questionForm.oninput = event => {
    if (financeScopeCurrent(scope)) financeUi.question = event.target.value;
  };
  questionForm.onsubmit = event => {
    event.preventDefault();
    const question = new FormData(event.currentTarget).get("question")?.trim();
    if (!question || !financeScopeCurrent(scope)) return;
    window.dispatchEvent(new CustomEvent("pf:ask-finance", { detail: {
      tenantId: currentTenantId(), prompt: financePrompt(question, overview, currency, verified, invoiceReady),
    } }));
  };
  // Read the live object on every handler run. Capturing it once goes stale as
  // soon as anything else re-derives finance state, and the write is lost.
  const financeNow = () => store.state.finance;
  const writable=()=>financeScopeCurrent(scope)&&financeUi.state==="ready"&&!financeUi.denied&&financeServerAvailable()&&financeManager()&&!financeUi.busy;
  const currentExpenseLink = draft => draft && financeUi.expenseLinkDraft === draft && canCreateInvoice(scope) &&
    draft.mount === expenseMount && expenseMount?.isConnected;
  const expenseLinkForm = () => expenseMount?.querySelector("[data-finance-expense-link-editor]");

  function focusExpenseLink(draft) {
    if (!canCreateInvoice(scope) || !expenseMount?.isConnected) return;
    const form = expenseLinkForm();
    const action = [...expenseMount.querySelectorAll("[data-act='finance-expense-link-open']")]
      .find(button => button.dataset.id === draft.transactionId);
    let target = "input[name='search']";
    if (draft.mustRefreshLedger) target = "[data-act='finance-expense-link-reload']";
    else if (draft.attempt) target = "button[type='submit']";
    else if (draft.projectsState === "unavailable") target = "[data-act='finance-expense-link-retry-projects']";
    const control = form?.querySelector(target + ":not(:disabled)") ||
      form?.querySelector("button:not(:disabled)") || action || expenseMount.querySelector("[data-finance-filter]");
    control?.focus({ preventScroll: true });
  }

  async function loadExpenseLinkProjects(draft) {
    if (!currentExpenseLink(draft) || !draft.canAssign || draft.projectsController) return;
    const controller = new AbortController();
    draft.projectsController = controller;
    draft.projectsState = "loading";
    void rerender();
    const current = () => currentExpenseLink(draft) && draft.projectsController === controller;
    try {
      const data = await invoiceDirectoryRead("/api/business-workspaces/records?tenant_id=" + encodeURIComponent(tenant), tenant, controller.signal);
      if (!current()) return;
      draft.choices = expenseProjectChoices(data, tenant);
      const currentProject = draft.choices.find(project => project.id === draft.currentProject?.id);
      draft.clientLinkRepair = Boolean(currentProject?.clientContactId && draft.clientContactId &&
        currentProject.clientContactId !== draft.clientContactId);
      draft.projectsState = "ready";
    } catch {
      if (!current()) return;
      draft.choices = [];
      draft.projectsState = "unavailable";
    } finally {
      if (current()) {
        draft.projectsController = null;
        await rerender();
        if (currentExpenseLink(draft) && (!expenseMount.contains(el.ownerDocument.activeElement) ||
            expenseLinkForm()?.contains(el.ownerDocument.activeElement))) focusExpenseLink(draft);
      }
    }
  }

  function showLatestExpenseLink(draft, row) {
    const project = expenseProjectView(row, tenant);
    const canAssign = canLinkExpenseProject(row, tenant, overview.today);
    if (!canAssign && !(project && canEditExpenseProject(row, tenant))) {
      closeFinanceExpenseLink();
      financeUi.notice = "This expense no longer has an available project action.";
      return;
    }
    draft.currentProject = project;
    draft.canAssign = canAssign;
    draft.clientContactId = row.clientContactId || null;
    draft.clientLinkRepair = false;
    draft.expectedRevision = projectLinkRevision(row);
    draft.projectId = project?.id || "";
    draft.amountMinor = row.amountMinor;
    draft.currency = row.currency;
    draft.amountLabel = invoiceAmount(row.amountMinor, row.currency);
    draft.description = row.description;
    draft.date = row.date;
    draft.dateLabel = fmtDate(row.date, { timeZone: "UTC" });
  }

  async function reloadExpenseLink(draft) {
    if (!currentExpenseLink(draft) || draft.busy || draft.attempt) return;
    const controller = new AbortController();
    draft.controller = controller;
    draft.busy = true;
    void rerender();
    const current = () => currentExpenseLink(draft) && draft.controller === controller;
    try {
      const result = await loadFinanceLedger({ signal: controller.signal });
      if (!current()) return;
      applyServerFinanceDocument(financePayload(result, tenant), ws);
      draft.mustRefreshLedger = false;
      draft.error = "Review the current project link before saving another change.";
      showLatestExpenseLink(draft, financeUi.paymentTransactions.get(draft.transactionId));
    } catch (error) {
      if (!current()) return;
      if ([401, 403].includes(error.status)) forgetDeniedFinance();
      else draft.error = "The saved expense could not be refreshed. Try again.";
    } finally {
      if (current() || (financeScopeCurrent(scope) && !financeUi.expenseLinkDraft && expenseMount?.isConnected)) {
        draft.controller = null;
        draft.busy = false;
        await rerender();
        focusExpenseLink(draft);
      }
    }
  }

  async function writeExpenseProjectLink(draft, projectId) {
    if (!currentExpenseLink(draft) || !writable() || draft.busy || draft.mustRefreshLedger) return;
    if (draft.attempt ? draft.attempt.projectId !== projectId :
      projectId === null ? !draft.currentProject : !draft.canAssign || !canSaveExpenseProjectLink(draft)) return;
    const controller = new AbortController();
    draft.controller = controller;
    draft.attempt ||= { projectId, expectedRevision: draft.expectedRevision, requestId: crypto.randomUUID() };
    draft.error = "";
    draft.busy = true;
    financeUi.notice = "";
    void rerender();
    const current = () => currentExpenseLink(draft) && draft.controller === controller;
    try {
      const response = await saveFinanceExpenseProjectLink(draft.transactionId, draft.attempt, { signal: controller.signal });
      if (!current()) return;
      const document = financePayload(response, tenant);
      const [row, ...duplicates] = document.transactions.filter(item => item.id === draft.transactionId);
      const revision = response.project_link_revision;
      const savedId = row?.projectId ?? null;
      const sameLink = savedId === projectId && projectLinkRevision(row) === revision;
      const selectedProject = draft.choices.find(item => item.id === projectId);
      if (!row || duplicates.length || row.amountMinor !== draft.amountMinor || row.currency !== draft.currency || row.date !== draft.date ||
          response.transaction_id !== draft.transactionId || response.project_id !== projectId ||
          revision === undefined || projectLinkRevision({ projectLinkRevision: revision }) === undefined || typeof response.replayed !== "boolean" ||
          (!response.replayed && (!sameLink || (projectId !== null && !expenseProjectView(row, tenant)))) ||
          (projectId !== null && selectedProject?.clientContactId && row.clientContactId !== selectedProject.clientContactId)) {
        throw new Error("The saved project link could not be verified.");
      }
      applyServerFinanceDocument(document, ws);
      financeUi.notice = response.replayed && !sameLink ? "The ledger now shows the current project link."
        : projectId === null ? "Project link removed." : "Expense linked to project.";
      closeFinanceExpenseLink();
    } catch (error) {
      if (!current()) return;
      if ([401, 403].includes(error.status)) {
        forgetDeniedFinance();
        financeUi.notice = "Current workspace access is required to organize expenses.";
      } else if (error.status === 409 || (error.status === 404 && error.code !== "EXPENSE_PROJECT_NOT_FOUND")) {
        draft.attempt = null;
        draft.mustRefreshLedger = true;
        draft.error = (error.message || "This expense changed.") + " Refresh the saved expense before making another change.";
      } else if (error.status >= 400 && error.status < 500 && ![408, 425, 429].includes(error.status)) {
        draft.attempt = null;
        draft.error = error.message || "The project link could not be changed.";
        if (error.code === "EXPENSE_PROJECT_NOT_FOUND") {
          draft.choices = [];
          draft.projectsState = "unavailable";
        }
      } else {
        draft.error = "The change could not be confirmed. Retry the original change.";
      }
    } finally {
      if (current() || (financeScopeCurrent(scope) && !financeUi.expenseLinkDraft && expenseMount?.isConnected)) {
        draft.controller = null;
        draft.busy = false;
        await rerender();
        focusExpenseLink(draft);
      }
    }
  }

  const linkForm = expenseLinkForm();
  if (linkForm) {
    const search = linkForm.elements.namedItem("search");
    const select = linkForm.elements.namedItem("projectId");
    const submit = linkForm.querySelector("button[type='submit']");
    const getDraft = () => {
      const draft = financeUi.expenseLinkDraft;
      return linkForm.isConnected && currentExpenseLink(draft) ? draft : null;
    };
    if (search && select && submit) {
      search.oninput = () => {
        const draft = getDraft();
        if (!draft || draft.busy || draft.attempt) return;
        draft.search = search.value;
        select.innerHTML = expenseProjectLinkOptions(draft);
        submit.disabled = !writable() || !canSaveExpenseProjectLink(draft);
      };
      select.onchange = () => {
        const draft = getDraft();
        if (!draft || draft.busy || draft.attempt) return;
        draft.projectId = select.value;
        submit.disabled = !writable() || !canSaveExpenseProjectLink(draft);
      };
    }
    linkForm.onsubmit = event => {
      event.preventDefault();
      const draft = getDraft();
      if (!draft || draft.busy || draft.mustRefreshLedger) return;
      if (draft.attempt) { void writeExpenseProjectLink(draft, draft.attempt.projectId); return; }
      draft.projectId = select?.value || "";
      if (canSaveExpenseProjectLink(draft)) void writeExpenseProjectLink(draft, draft.projectId);
    };
  }

  const currentExpense = draft => draft && financeUi.expenseDraft === draft && canCreateInvoice(scope)
    && draft.mount === expenseMount && expenseMount.isConnected;

  function focusExpense(selector) {
    const control = expenseMount.querySelector(selector);
    control?.focus({ preventScroll: true });
  }

  async function loadExpenseProjects(draft) {
    if (!currentExpense(draft) || draft.projectsController || !canStartExpense(draft)) return;
    const controller = new AbortController();
    const tenant = currentTenantId();
    draft.projectsController = controller;
    const current = () => currentExpense(draft) && draft.projectsController === controller && canStartExpense(draft);
    try {
      const data = await invoiceDirectoryRead("/api/business-workspaces/records?tenant_id=" + encodeURIComponent(tenant), tenant, controller.signal);
      if (!current()) return;
      draft.projects = expenseProjectChoices(data, tenant, draft.pinnedProjectId);
      draft.projectsState = draft.pinnedProjectId && !draft.projects.length ? "missing" : "ready";
    } catch {
      if (!current()) return;
      draft.projects = [];
      draft.projectsState = "unavailable";
    } finally {
      if (current()) {
        draft.projectsController = null;
        const field = el.ownerDocument.activeElement;
        const fieldName = field?.closest("[data-finance-expense-form]") ? field.name : "";
        const caret = fieldName ? field.selectionStart : null;
        await rerender();
        if (currentExpense(draft) && fieldName) {
          const form = expenseMount.querySelector("[data-finance-expense-form]");
          const replacement = form?.elements.namedItem(fieldName);
          replacement?.focus({ preventScroll: true });
          if (Number.isInteger(caret)) replacement?.setSelectionRange(caret, caret);
        }
      }
    }
  }

  const expenseForm = el.querySelector("[data-finance-expense-form]");
  if (expenseForm) {
    const editableExpense = () => {
      const draft = financeUi.expenseDraft;
      return currentExpense(draft) && !draft.busy && !draft.attempt ? draft : null;
    };
    function readExpenseForm(draft) {
      const fields = new FormData(expenseForm);
      for (const key of ["description", "amount", "currency", "spent_on", "category", "account", "project_id", "receipt_reference"]) {
        if (fields.has(key) && !(key === "project_id" && draft.pinnedProjectId)) draft[key] = String(fields.get(key) ?? "");
      }
    }
    expenseForm.oninput = expenseForm.onchange = event => {
      const draft = editableExpense();
      if (draft && event.target.type !== "file") readExpenseForm(draft);
    };
    expenseForm.elements.namedItem("receipt_attachment").onchange = async event => {
      const draft = editableExpense();
      const file = event.target.files?.[0];
      if (!draft || !file) return;
      readExpenseForm(draft);
      draft.attachmentFile = null;
      draft.fileError = "";
      draft.error = "";
      try {
        validateFinanceReceiptFile(file);
        draft.attachmentFile = file;
      } catch (error) { draft.fileError = error.message; }
      await rerender();
      if (currentExpense(draft)) focusExpense("[data-finance-expense-form] input[type=file]");
    };
    expenseForm.onsubmit = event => {
      event.preventDefault();
      const draft = financeUi.expenseDraft;
      if (!currentExpense(draft) || !writable() || draft.busy || draft.fileError) return;
      if (!draft.attempt) {
        if (!canStartExpense(draft)) return;
        readExpenseForm(draft);
      }
      void writeFinanceExpense(draft);
    };
  }

  async function writeFinanceExpense(draft) {
    let details;
    if (!draft.attempt) {
      try { details = validateFinanceExpense(draft, overview.today); }
      catch (error) {
        draft.error = error.message;
        await rerender();
        if (currentExpense(draft)) focusExpense("[data-finance-expense-save]");
        return;
      }
    }
    const tenant = currentTenantId();
    const controller = new AbortController();
    draft.busy = true;
    draft.controller = controller;
    draft.error = "";
    financeUi.notice = "";
    void rerender();
    const current = () => currentExpense(draft) && draft.controller === controller;
    let savedId = "";
    try {
      if (!draft.attempt) {
        const encoded = draft.attachmentFile ? await encodeFinanceReceiptFile(draft.attachmentFile) : null;
        if (!current() || !canStartExpense(draft)) return;
        draft.attempt = {
          body: { request_id: crypto.randomUUID(), ...details, ...(encoded ? { attachment: encoded.attachment } : {}) },
          sha256: encoded?.sha256 ?? null,
        };
      }
      const { body, sha256 } = draft.attempt;
      const response = await recordFinanceExpense(body, { signal: controller.signal });
      if (!current()) return;
      const document = financePayload(response, tenant);
      const row = document.transactions.find(item => item.id === response.transaction_id);
      if (!row || typeof row.id !== "string" || !row.id || row.testMode || row.source !== "manual" ||
          row.amountMinor !== -body.amount_minor || row.date !== body.spent_on || row.description !== body.description ||
          row.currency !== body.currency || row.category !== body.category || row.account !== (body.account || "Manual ledger") ||
          typeof response.replayed !== "boolean" ||
          (!response.replayed && (row.voidedAt || (row.projectId ?? null) !== (body.project_id ?? null) ||
            (body.project_id && !expenseProjectView(row, tenant))))) throw new Error("The recorded expense could not be verified.");
      if (!response.replayed) {
        const receipt = financeReceiptView(row.receipt);
        const expectedReference = (body.receipt_reference || body.attachment?.file_name || "").trim().replace(/\s+/gu, " ");
        if ((expectedReference && receipt?.reference !== expectedReference) ||
            (body.attachment && (receipt?.attachment?.fileName !== body.attachment.file_name ||
            receipt.attachment.mediaType !== body.attachment.media_type || receipt.attachment.byteLength !== draft.attachmentFile?.size ||
            (sha256 && receipt.attachment.sha256 !== sha256)))) throw new Error("The saved expense receipt could not be verified.");
      }
      applyServerFinanceDocument(document, ws);
      financeUi.currency = body.currency;
      financeUi.txFilter = "all";
      const index = moneyView().transactions.filter(tx => tx.currency === body.currency).findIndex(tx => tx.id === row.id);
      financeUi.txPage = Math.floor(Math.max(0, index) / pageSize);
      financeUi.notice = index < 0 ? "Original expense confirmed. It is no longer in the current ledger view."
        : response.replayed ? "Original expense confirmed." : "Expense recorded.";
      savedId = row.id;
    } catch (error) {
      if (!current()) return;
      if ([401, 403].includes(error.status)) {
        forgetDeniedFinance();
        financeUi.notice = "Current workspace access is required to record an expense.";
        void rerender();
      } else if (error.status >= 400 && error.status < 500 && ![408, 425, 429].includes(error.status)) {
        draft.attempt = null;
        draft.error = error.message || "Check the expense details and try again.";
        if (draft.pinnedProjectId && error.code === "EXPENSE_PROJECT_NOT_FOUND") {
          draft.projects = [];
          draft.projectsState = "missing";
        }
      } else {
        draft.error = draft.attempt ? "The save could not be confirmed. Retry the original expense to check it."
          : error.message || "The receipt file could not be prepared.";
      }
    } finally {
      if (current()) {
        draft.controller = null;
        draft.busy = false;
        if (savedId) closeFinanceExpense();
        await rerender();
        if (financeScopeCurrent(scope) && expenseMount.isConnected) {
          if (savedId && !financeUi.expenseDraft) {
            if (!focusSavedTransaction(expenseMount, savedId)) {
              expenseMount.querySelector("[data-finance-receipts]")?.focus();
            }
          } else if (!savedId) focusExpense("[data-finance-expense-save]:not(:disabled), [data-act=finance-expense-retry-project]");
        }
      }
    }
  }

  el.querySelectorAll("[data-expense-project-link]").forEach(link => link.addEventListener("click", event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    if (!financeScopeCurrent(scope) || financeUi.denied || !link.isConnected) return;
    window.dispatchEvent(new CustomEvent("pf:open-finance-expense-project", { detail: {
      tenantId: currentTenantId(), kind: "project", recordId: link.dataset.expenseProjectLink,
    } }));
  }));
  const canWriteMatch = (invoiceId = "") => writable() && (invoiceId === null || financeUi.invoiceState === "ready");
  const makeMatchDraft = (transactionId, transaction) => ({
    transactionId,
    matchId: transaction.invoiceMatch?.id ?? null,
    invoiceId: transaction.invoiceMatch?.invoiceId ?? "",
    error: "",
    attempt: null,
  });

  function focusMatch(transactionId) {
    const owner = el.ownerDocument;
    const form = [...owner.querySelectorAll("[data-finance-invoice-match-form]")].find(node => node.dataset.id === transactionId);
    const action = [...owner.querySelectorAll('[data-act="invoice-match-edit"], [data-act="invoice-match-remove"], [data-act="invoice-match-retry"]')]
      .find(node => node.dataset.id === transactionId && !node.disabled);
    const select = form?.elements.namedItem("invoiceId");
    const editorAction = select && !select.disabled ? select : form?.querySelector('button[type="submit"]:not(:disabled)');
    (editorAction || action)?.focus({ preventScroll: true });
  }

  async function writeInvoiceMatch(draft, invoiceId) {
    if (financeUi.invoiceMatchDraft !== draft || !(draft.attempt ? writable() : canWriteMatch(invoiceId))) return;
    if (draft.attempt && draft.attempt.invoiceId !== invoiceId) return;
    if (!draft.attempt && invoiceId !== null && financeUi.invoiceVoidDraft?.id === invoiceId) return;
    const tenant = currentTenantId();
    const previousInvoiceId = financeUi.paymentTransactions.get(draft.transactionId)?.invoiceMatch?.invoiceId;
    draft.attempt ||= { requestId: crypto.randomUUID(), expectedMatchId: draft.matchId, invoiceId };
    draft.error = "";
    financeUi.busy = true;
    rerender();
    try {
      const response = await saveFinanceInvoiceMatch(draft.transactionId, draft.attempt);
      if (!financeScopeCurrent(scope)) return;
      const verified = financePayload(response, tenant);
      const recordedMatch = invoicePaymentMatchView(response.match);
      const currentRow = verified.transactions.find(row => row.id === draft.transactionId);
      const currentMatch = invoicePaymentMatchView(currentRow?.invoiceMatch);
      if (!currentRow || (invoiceId === null ? response.match !== null : recordedMatch?.invoiceId !== invoiceId)) {
        throw new Error("Unable to confirm the saved match.");
      }
      const currentMatchId = currentMatch?.id ?? null, recordedMatchId = recordedMatch?.id ?? null;
      if (response.replayed !== true && currentMatchId !== recordedMatchId) throw new Error("Unable to confirm the saved match.");
      applyServerFinanceDocument(verified, ws);
      financeUi.invoiceMatchDraft = null;
      if (currentMatch) keepFullyPaidInvoiceVisible(financeUi.invoices?.find(row => row.id === currentMatch.invoiceId), verified);
      const visibleInvoiceId = currentMatch?.invoiceId || invoiceId || previousInvoiceId;
      const invoiceIndex = filteredSavedInvoices().findIndex(row => row.id === visibleInvoiceId);
      if (invoiceIndex >= 0) {
        financeUi.openInvoiceId = visibleInvoiceId;
        financeUi.invoicePage = Math.floor(invoiceIndex / 20);
      }
      financeUi.notice = response.replayed && currentMatchId !== recordedMatchId
        ? "The match changed after the original update. The ledger now shows its current state."
        : invoiceId ? "Payment matched to invoice." : "Invoice match removed.";
    } catch (error) {
      if (!financeScopeCurrent(scope)) return;
      if ([401, 403].includes(error.status)) {
        ++invoiceLoadGeneration;
        forgetDeniedFinance();
        financeUi.notice = "Sign in with current workspace access to match payments.";
      } else if (error.status === 409) {
        draft.attempt = null;
        draft.error = error.message || "This match changed. Review the saved ledger.";
        try {
          const refreshed = await loadFinanceLedger();
          if (!financeScopeCurrent(scope)) return;
          const verified = financePayload(refreshed, tenant);
          applyServerFinanceDocument(verified, ws);
          const savedMatch = financeUi.paymentTransactions.get(draft.transactionId)?.invoiceMatch;
          draft.matchId = savedMatch?.id ?? null;
          draft.invoiceId = savedMatch?.invoiceId ?? draft.invoiceId;
        } catch (refreshError) {
          if (!financeScopeCurrent(scope)) return;
          if ([401, 403].includes(refreshError.status)) {
            ++invoiceLoadGeneration;
            forgetDeniedFinance();
            financeUi.notice = "Sign in with current workspace access to match payments.";
          } else draft.error = "The ledger could not be refreshed. Refresh before matching.";
        }
      } else if (error.status >= 400 && error.status < 500 && ![408, 425, 429].includes(error.status)) {
        draft.attempt = null;
        draft.error = error.message || "This transaction could not be matched.";
      } else {
        draft.error = "The update could not be confirmed. Retry the original request.";
      }
    } finally {
      if (financeScopeCurrent(scope)) {
        financeUi.busy = false;
        rerender();
        focusMatch(draft.transactionId);
      }
    }
  }

  const matchForm = el.querySelector("[data-finance-invoice-match-form]");
  if (matchForm) {
    const select = matchForm.elements.namedItem("invoiceId");
    select?.addEventListener("change", () => {
      const draft = financeUi.invoiceMatchDraft;
      if (canWriteMatch() && draft?.transactionId === matchForm.dataset.id && !draft.attempt) draft.invoiceId = select.value;
    });
    matchForm.addEventListener("submit", event => {
      event.preventDefault();
      const draft = financeUi.invoiceMatchDraft;
      if (draft?.transactionId !== matchForm.dataset.id || !(draft.attempt ? writable() : canWriteMatch())) return;
      const invoiceId = draft.attempt?.invoiceId ?? select?.value;
      if (!invoiceId) return;
      draft.invoiceId = invoiceId;
      void writeInvoiceMatch(draft, invoiceId);
    });
  }
  const currentRecording = draft => draft && financeUi.invoicePaymentDraft === draft && canCreateInvoice(scope)
    && window.location.hash === draft.route;
  function focusRecording(invoiceId, saved = false) {
    const card = [...el.ownerDocument.querySelectorAll("[data-saved-invoice]")].find(node => node.dataset.savedInvoice === invoiceId);
    if (!card) {
      if (saved) el.ownerDocument.querySelector("[data-invoice-status]")?.focus({ preventScroll: true });
      return;
    }
    card.open = true;
    const target = saved ? card.querySelector("summary") : card.querySelector(
      "[data-invoice-record-payment-form] input:not(:disabled), [data-invoice-record-payment-save]:not(:disabled), [data-act='invoice-record-payment']"
    );
    target?.focus({ preventScroll: true });
  }

  const recordingForm = el.querySelector("[data-invoice-record-payment-form]");
  function readRecordingForm(form, draft) {
    const fields = new FormData(form);
    for (const key of ["amount", "receivedOn", "account", "receiptReference"]) draft[key] = String(fields.get(key) || "");
  }
  if (recordingForm) {
    const editableDraft = () => {
      const draft = financeUi.invoicePaymentDraft;
      return draft?.invoiceId === recordingForm.dataset.id && currentRecording(draft) && !draft.busy && !draft.attempt ? draft : null;
    };
    recordingForm.oninput = event => {
      const draft = editableDraft();
      if (draft && event.target.type !== "file") readRecordingForm(recordingForm, draft);
    };
    recordingForm.querySelector("[data-invoice-record-payment-file]")?.addEventListener("change", async event => {
      const draft = editableDraft();
      const file = event.target.files?.[0];
      if (!draft || !file) return;
      readRecordingForm(recordingForm, draft);
      const preview = { blob: null, status: "Checking receipt…" };
      try {
        validateFinanceReceiptFile(file);
        draft.attachmentFile = file;
        draft.attachmentPreview = preview;
        draft.error = "";
      } catch (error) {
        draft.error = error.message;
      }
      rerender();
      el.ownerDocument.querySelector("[data-invoice-record-payment-file]")?.focus({ preventScroll: true });
      if (draft.attachmentPreview !== preview) return;
      try {
        preview.blob = await readInvoicePaymentReceiptPreview(file);
        preview.status = "";
      } catch (error) {
        preview.status = error.message || "The receipt preview is unavailable.";
      }
      if (!currentRecording(draft) || draft.attachmentPreview !== preview || draft.busy || draft.attempt) return;
      const currentForm = el.ownerDocument.querySelector("[data-invoice-record-payment-form]");
      if (currentForm?.dataset.id !== draft.invoiceId) return;
      const previewButton = currentForm.querySelector('[data-act="invoice-record-payment-preview-file"]');
      const previewStatus = currentForm.querySelector("[data-invoice-record-payment-preview-status]");
      if (previewButton) previewButton.disabled = !preview.blob;
      if (previewStatus) previewStatus.textContent = preview.status;
    });
    recordingForm.onsubmit = event => {
      event.preventDefault();
      const draft = financeUi.invoicePaymentDraft;
      if (!draft || draft.invoiceId !== recordingForm.dataset.id || !currentRecording(draft) || draft.busy) return;
      if (!draft.attempt) readRecordingForm(recordingForm, draft);
      void writeRecordedPayment(draft);
    };
  }

  async function writeRecordedPayment(draft) {
    if (!currentRecording(draft) || !writable() || financeUi.invoiceState !== "ready") return;
    const invoice = financeUi.invoices?.find(row => row.id === draft.invoiceId);
    if (!invoice) return;
    const view = invoicePaymentsForView?.get(draft.invoiceId);
    let values;
    if (!draft.attempt) {
      if (!view || invoice.status === "void") return;
      if (invoice.currency !== draft.currency) {
        draft.expectedUpdatedAt = invoice.updatedAt;
        draft.currency = invoice.currency;
        draft.amount = "";
        draft.error = "The invoice currency changed. Enter the amount again in " + invoice.currency + ".";
        rerender();
        focusRecording(draft.invoiceId);
        return;
      }
      try {
        values = validateInvoicePaymentDraft(draft, { today: overview.today, balanceMinor: view.balanceMinor });
      } catch (error) {
        draft.error = error.message;
        rerender();
        focusRecording(draft.invoiceId);
        return;
      }
    }
    const tenant = currentTenantId();
    const controller = new AbortController();
    draft.busy = true;
    draft.controller = controller;
    draft.error = "";
    financeUi.invoiceNotice = "";
    rerender();
    const current = () => currentRecording(draft) && draft.controller === controller;
    let saved = false;
    try {
      if (!draft.attempt) {
        const encoded = draft.attachmentFile ? await encodeFinanceReceiptFile(draft.attachmentFile) : null;
        if (!current()) return;
        draft.attempt = {
          sha256: encoded?.sha256 ?? null,
          body: {
            request_id: crypto.randomUUID(), expected_updated_at: draft.expectedUpdatedAt,
            amount_minor: values.amountMinor, received_on: values.receivedOn,
            ...(values.account ? { account: values.account } : {}),
            ...(values.receiptReference ? { receipt_reference: values.receiptReference } : {}),
            ...(encoded ? { attachment: encoded.attachment } : {}),
          },
        };
      }
      const { body, sha256 } = draft.attempt;
      const response = await recordInvoicePaymentOnServer(draft.invoiceId, body, { signal: controller.signal });
      if (!current()) return;
      const ledger = financePayload(response, tenant);
      const proof = response.recorded;
      const row = ledger.transactions.find(item => item.id === proof?.transactionId);
      const match = invoicePaymentMatchView(row?.invoiceMatch);
      const stillMatched = Boolean(!row?.voidedAt && match?.invoiceId === draft.invoiceId && match.id === proof?.matchId);
      if (!row || response.transaction?.id !== row.id || row.testMode || row.amountMinor !== body.amount_minor ||
          row.currency !== draft.currency || row.date !== body.received_on || row.source !== "manual" ||
          row.category !== "Service income" || proof?.invoiceId !== draft.invoiceId ||
          typeof proof.matchId !== "string" || !proof.matchId || typeof response.replayed !== "boolean" ||
          (!response.replayed && !stillMatched)) throw new Error("The saved payment could not be verified.");
      if (!response.replayed) {
        const receipt = financeReceiptView(row.receipt);
        const reference = (body.receipt_reference || body.attachment?.file_name || "").trim().replace(/\s+/gu, " ");
        if ((reference && receipt?.reference !== reference) || (body.attachment &&
            (receipt?.attachment?.fileName !== body.attachment.file_name || receipt.attachment.mediaType !== body.attachment.media_type ||
             receipt.attachment.byteLength !== draft.attachmentFile?.size || (sha256 && receipt.attachment.sha256 !== sha256)))) {
          throw new Error("The saved payment receipt could not be verified.");
        }
      }
      applyServerFinanceDocument(ledger, ws);
      financeUi.openInvoiceId = draft.invoiceId;
      const latestMatch = financeUi.paymentTransactions.get(row.id)?.invoiceMatch;
      if (latestMatch?.invoiceId === draft.invoiceId && latestMatch.id === proof.matchId) keepFullyPaidInvoiceVisible(invoice, ledger);
      financeUi.invoiceNotice = latestMatch?.invoiceId === draft.invoiceId && latestMatch.id === proof.matchId
        ? (response.replayed ? "Original payment confirmed for " : "Payment recorded for ") + invoice.number + "."
        : "Original payment confirmed. Check its current status under Transactions & receipts.";
      saved = true;
    } catch (error) {
      if (!current()) return;
      if ([401, 403].includes(error.status)) {
        forgetDeniedFinance();
        financeUi.invoiceNotice = "Current workspace access is required to record a payment.";
        rerender();
      } else if ([404, 409].includes(error.status)) {
        draft.attempt = null;
        draft.error = error.code === "INVOICE_PAYMENT_EXCEEDS_BALANCE" ? "The invoice balance changed. Check the remaining balance before recording this payment."
          : "The invoice could not accept this payment. Check its latest details.";
        const [, refreshed] = await Promise.allSettled([loadSavedInvoices(rerender, true), loadFinanceLedger({ signal: controller.signal })]);
        if (!current()) return;
        if (refreshed.status === "fulfilled") {
          try { applyServerFinanceDocument(financePayload(refreshed.value, tenant), ws); }
          catch { draft.error = "Saved payment evidence could not be verified. Refresh the ledger before retrying."; }
        }
        const latest = financeUi.invoices?.find(row => row.id === draft.invoiceId);
        if (latest) {
          draft.expectedUpdatedAt = latest.updatedAt;
          if (latest.currency !== draft.currency) {
            draft.currency = latest.currency;
            draft.amount = "";
            draft.error = "The invoice currency changed. Enter the amount again in " + latest.currency + ".";
          }
        }
      } else if (error.status >= 400 && error.status < 500 && ![408, 425, 429].includes(error.status)) {
        draft.attempt = null;
        draft.error = error.message || "Check the payment details and try again.";
      } else {
        draft.error = draft.attempt ? "The save could not be confirmed. Retry the original payment to check it."
          : error.message || "The receipt file could not be prepared.";
      }
    } finally {
      if (current()) {
        draft.busy = false;
        draft.controller = null;
        if (saved) financeUi.invoicePaymentDraft = null;
        await rerender();
        if (financeScopeCurrent(scope) && window.location.hash === draft.route) focusRecording(draft.invoiceId, saved);
      }
    }
  }

  const accountingMount = el.closest("[data-workspace-page-body], [data-overlay-body]") || el.parentElement?.parentElement;
  let invoiceEmailEditor;

  async function openLinkedInvoiceProject(id, button) {
    const card = button.closest("[data-saved-invoice]");
    const projectId = button.dataset.projectId;
    const invoice = financeUi.invoices?.find(row => row.id === id);
    const route = window.location.hash;
    const current = () => button.isConnected && card?.open && window.location.hash === route &&
      accountingTab === "overview" && canImportCustomerInvoice(scope);
    if (!current() || button.disabled || financeUi.invoiceState !== "ready" ||
        !canLinkSavedInvoice(invoice, scope) || !isInvoiceProjectId(projectId) || invoice.projectId !== projectId ||
        typeof onOpenInvoiceProject !== "function") return;
    button.disabled = true;
    let notice;
    try {
      const snapshot = await readSavedInvoiceSnapshot(tenant, current);
      if (!snapshot || !current()) return;
      const fresh = snapshot.rows.find(row => row.id === id);
      if (snapshot.version < financeUi.invoiceVersion || !canLinkSavedInvoice(fresh, scope) || fresh.number !== invoice.number ||
          fresh.projectId !== projectId || (fresh.clientContactId ?? null) !== (invoice.clientContactId ?? null)) {
        notice = "The saved invoice’s project link changed. Refresh invoices and review the saved link.";
      } else if (onOpenInvoiceProject(fresh)) return;
      else notice = "The linked project could not be opened. Try again.";
    } catch (error) {
      if (!current()) return;
      if ([401, 403].includes(error.status)) {
        ++invoiceLoadGeneration;
        forgetDeniedFinance();
        await rerender();
        return;
      }
      notice = "The invoice’s project link could not be checked. Refresh invoices and try again.";
    } finally {
      if (current()) button.disabled = false;
    }
    if (!current()) return;
    financeUi.openInvoiceId = id;
    financeUi.invoiceNotice = notice;
    await rerender();
    if (financeScopeCurrent(scope) && window.location.hash === route) {
      const invoiceCard = accountingMount?.querySelector(`[data-saved-invoice="${CSS.escape(id)}"]`);
      invoiceCard?.querySelector('[data-act="invoice-open-linked-project"]')?.focus({ preventScroll: true });
    }
  }

  function closeInvoiceEmail(focus = false) {
    const editor = invoiceEmailEditor;
    if (!editor) return;
    invoiceEmailEditor = null;
    editor.card.removeEventListener("toggle", editor.onToggle);
    editor.observer?.disconnect();
    editor.view?.destroy();
    if (focus && editor.button.isConnected && editor.card.open) editor.button.focus({ preventScroll: true });
  }

  function openInvoiceEmail(id, button, mode) {
    const invoice = financeUi.invoices?.find(row => row.id === id);
    const card = button.closest("[data-saved-invoice]");
    const slot = card?.querySelector("[data-invoice-email-slot]");
    const reminder = mode === "reminder";
    const eligible = reminder ? canPrepareInvoiceReminder : canPrepareInvoiceEmail;
    if (!card?.open || !slot?.isConnected || financeUi.invoiceState !== "ready" || !eligible(invoice, scope)) return;

    const evidence = financeUi.collectionLedger, originStatus = financeUi.invoiceStatus;
    const observedInvoiceVersion = financeUi.invoiceVersion;
    const displayedBalance = reminder ? overdueReminderAmount(invoice, savedCollectionBalances(), invoiceIssuanceToday()) : null;
    if (reminder && displayedBalance === null) return;

    closeInvoiceEmail();
    const route = window.location.hash, tenant = invoice.tenantId;
    const editor = { button, card, onToggle: () => { if (!card.open) closeInvoiceEmail(); } };
    invoiceEmailEditor = editor;
    card.addEventListener("toggle", editor.onToggle);
    const current = () => invoiceEmailEditor === editor && slot.isConnected && card.open &&
      accountingTab === "overview" && window.location.hash === route && financeUi.invoiceState === "ready" &&
      activeInvoiceStillMatches() &&
      (!reminder || (financeUi.invoiceStatus === originStatus && financeUi.collectionLedger === evidence &&
        evidence.version >= financeUi.ledgerVersion));

    function activeInvoiceStillMatches() {
      const row = financeUi.invoices?.find(row => row.id === id && row.updatedAt === invoice.updatedAt);
      return Boolean(row && eligible(row, scope));
    }

    editor.view = mountInvoiceEmailDraft(slot, {
      mode,
      isCurrent: current,
      onClose: () => { if (invoiceEmailEditor === editor) closeInvoiceEmail(true); },
      async prepare(signal) {
        let snapshot, paymentEvidence;
        try {
          if (reminder) paymentEvidence = await loadFinanceLedger({ signal, verifyPayments: true });
          if (!current()) return null;
          // The unchanged invoice version brackets the payment read with two verified snapshots.
          snapshot = await readSavedInvoiceSnapshot(tenant, current, signal);
        } catch (error) {
          if (current() && [401, 403].includes(error.status)) {
            ++invoiceLoadGeneration;
            closeInvoiceEmail();
            forgetDeniedFinance();
            rerender();
          }
          throw new Error(reminder ? "Verified invoices and payments are unavailable. Refresh balances to try again."
            : "Saved invoices are unavailable. Refresh invoices to try again.");
        }
        if (!current() || !snapshot) return null;

        const fresh = snapshot.rows.find(row => row.id === id);
        const sameInvoice = snapshot.version >= financeUi.invoiceVersion &&
          fresh?.updatedAt === invoice.updatedAt && fresh?.number === invoice.number;
        if (!reminder) {
          if (!sameInvoice || !canRecordInvoiceIssuance(fresh)) {
            throw new Error("This invoice changed. Refresh invoices and review the saved draft.");
          }
          return fresh;
        }
        if (!sameInvoice || snapshot.version !== observedInvoiceVersion) {
          throw new Error("Saved invoices changed. Refresh balances and review this saved invoice.");
        }

        const ledger = financePayload(paymentEvidence, tenant);
        const matched = ledger.transactions.filter(row => row.invoiceMatch?.invoiceId === id && !row.voidedAt && !row.testMode);
        const validMatches = new Set(matched.map(row => row.id)).size === matched.length &&
          matched.every(row => row.currency === fresh.currency && canMatchInvoicePayment(row));
        if (paymentEvidence.payment_evidence_verified !== true || !validMatches ||
            ledger.version < Math.max(evidence.version, financeUi.ledgerVersion)) {
          throw new Error("Saved invoice payments could not be verified. Refresh balances to try again.");
        }
        const asOf = new Date(), today = invoiceIssuanceToday(asOf);
        const overdue = overdueInvoiceBalances([fresh], ledger.transactions, { today, asOf });
        const remainingMinor = overdueReminderAmount(fresh, { overdue }, today);
        if (remainingMinor === null || remainingMinor !== displayedBalance) {
          throw new Error("This invoice balance changed. Refresh balances and review the remaining amount.");
        }
        return { invoice: fresh, remainingMinor, originalNumber: invoiceOriginalNumber(fresh) || undefined };
      },
      printClientCopy: fresh => openInvoicePrintable(fresh, "ChicagoShots", { clientCopy: true }),
    });
    watchAccountingEditorMount(editor, slot, () => {
      if (invoiceEmailEditor === editor && !current()) closeInvoiceEmail();
    });
  }

  el.querySelector("[data-invoice-import-file]")?.addEventListener("change", async event => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || invoiceImportReading || invoiceDraft || invoiceOriginalDraft ||
        financeUi.invoiceState !== "ready" || !canImportCustomerInvoice(scope)) return;
    const route = window.location.hash;
    const current = () => canImportCustomerInvoice(scope) && accountingMount?.isConnected &&
      window.location.hash === route && accountingTab === "overview";
    const reading = {};
    invoiceImportReading = reading;
    financeUi.invoiceNotice = "";
    rerender();
    let mediaType;
    try {
      mediaType = validateFinanceReceiptFile(file);
    } catch (error) {
      if (invoiceImportReading !== reading) return;
      invoiceImportReading = null;
      if (!current()) return;
      financeUi.invoiceNotice = error.message?.replace("receipt file", "invoice file") || "The invoice file could not be read.";
      await rerender();
      if (current()) accountingMount.querySelector('[data-act="invoice-import"]')?.focus();
      return;
    }
    let documentReview = null;
    if (mediaType === "application/pdf") {
      try {
        const { analyzeFile } = await import("./docanalyzer.js?v=phantom-live-20261221-418");
        const analysis = await analyzeFile(file);
        const parsed = analysis.documentInvoiceReview;
        if (parsed) documentReview = checkedDocumentInvoiceReview({ ...parsed, notes: "" });
      } catch { /* An unreadable PDF can still be entered and saved with its original. */ }
    }
    if (invoiceImportReading !== reading) return;
    invoiceImportReading = null;
    if (!current()) return;
    await rerender();
    if (!current() || invoiceDraft || invoiceOriginalDraft) return;
    beginInvoiceDraft(accountingMount.querySelector("[data-saved-invoices]"), rerender, {
      documentReview: documentReview || { defaults: {} },
      originalImport: { file, needsManualDetails: !documentReview }, isCurrent: current,
    });
  });
  const currentOriginal = draft => draft && invoiceOriginalDraft === draft && canCreateInvoice(scope) &&
    canManageActiveOrg() && currentTenantId() === "client-chicagoshots" && accountingMount?.isConnected &&
    window.location.hash === draft.route && accountingTab === "overview";

  function originalInvoiceCard(id) {
    return [...(accountingMount?.querySelectorAll("[data-saved-invoice]") || [])].find(row => row.dataset.savedInvoice === id);
  }

  function focusOriginalInvoice(id, completed = false) {
    const card = originalInvoiceCard(id);
    if (card) card.open = true;
    const editor = card?.querySelector("[data-invoice-original-editor]");
    const target = completed ? card?.querySelector("summary")
      : editor?.querySelector("[data-act=invoice-original-save]:not(:disabled)") || editor?.querySelector("[data-act=invoice-original-browse]:not(:disabled)");
    target?.focus({ preventScroll: true });
  }

  async function openOriginalInvoiceEditor(id, remove = false) {
    const invoice = financeUi.invoices?.find(row => row.id === id);
    if (invoiceOriginalDraft || financeUi.invoiceState !== "ready" || !canManageInvoiceOriginal(invoice, scope) ||
        (remove && !invoice.originalAttachment)) return;
    const draft = {
      id, number: invoice.number, expectedUpdatedAt: invoice.updatedAt, previous: invoice.originalAttachment,
      route: window.location.hash, remove, file: null, attempt: null, error: "", busy: false,
    };
    invoiceOriginalDraft = draft;
    financeUi.openInvoiceId = id;
    financeUi.invoiceNotice = "";
    await rerender();
    if (currentOriginal(draft)) focusOriginalInvoice(id);
  }

  async function refreshOriginalInvoice(draft, message) {
    const id = draft.id;
    discardInvoiceOriginal();
    financeUi.invoiceNotice = message;
    financeUi.openInvoiceId = id;
    await loadSavedInvoices(rerender, true);
    if (financeScopeCurrent(scope) && window.location.hash === draft.route) focusOriginalInvoice(id, true);
  }

  async function saveOriginalInvoice(id) {
    const draft = invoiceOriginalDraft;
    if (draft?.id !== id || !currentOriginal(draft) || draft.busy ||
        (!draft.attempt && !draft.remove && !draft.file)) return;
    const tenant = currentTenantId();
    const invoice = financeUi.invoices?.find(row => row.id === id);
    if (!draft.attempt && (!canManageInvoiceOriginal(invoice, scope) || draft.expectedUpdatedAt !== invoice.updatedAt)) {
      await refreshOriginalInvoice(draft, "The invoice changed. Review its current original before saving again.");
      return;
    }

    const controller = new AbortController();
    draft.controller = controller;
    draft.busy = true;
    draft.error = "";
    watchAccountingEditorMount(draft, accountingMount, () => {
      if (invoiceOriginalDraft === draft && !currentOriginal(draft)) interruptInvoiceOriginal();
    });
    const current = () => currentOriginal(draft) && draft.controller === controller && !controller.signal.aborted;
    rerender();
    let confirmed = false;
    try {
      if (!draft.attempt) {
        const encoded = draft.remove ? null : await encodeFinanceReceiptFile(draft.file);
        if (!current()) return;
        if (encoded && !encoded.sha256) throw new Error("Your browser could not verify the selected file.");
        const metadata = encoded ? {
          fileName: encoded.attachment.file_name, mediaType: encoded.attachment.media_type,
          byteLength: draft.file.size, sha256: encoded.sha256,
        } : null;
        draft.attempt = { attachment: encoded?.attachment ?? null, metadata };
      }
      const result = await saveInvoiceOriginalOnServer(id, {
        expectedUpdatedAt: draft.expectedUpdatedAt, attachment: draft.attempt.attachment, signal: controller.signal,
      });
      if (!current()) return;
      const [saved] = savedInvoiceView({
        ok: result?.ok, tenant_id: tenant, tenantId: tenant, version: result?.version, invoices: [result?.invoice],
      }, tenant);
      const prior = Date.parse(draft.expectedUpdatedAt), applied = Date.parse(saved.updatedAt);
      if (saved.id !== id || saved.number !== draft.number || typeof result.changed !== "boolean" ||
          !sameInvoiceOriginal(saved.originalAttachment, draft.attempt.metadata) || applied < prior ||
          (result.changed && applied === prior)) throw new Error("The saved original could not be verified.");
      const desired = draft.attempt.metadata;
      const visibleVersion = financeUi.invoiceVersion;
      const rows = financeUi.invoices;
      const position = rows?.findIndex(row => row.id === id) ?? -1;
      const canApply = financeUi.invoiceState === "ready" && position >= 0 &&
        ((result.changed && result.version === visibleVersion + 1) ||
         (!result.changed && result.version === visibleVersion && rows[position].updatedAt === saved.updatedAt));
      if (canApply) {
        ++invoiceLoadGeneration;
        applySavedInvoiceRows(rows.map((row, index) => index === position ? saved : row), result.version);
      }
      const refresh = !canApply && result.version >= visibleVersion;
      const visible = financeUi.invoices?.find(row => row.id === id);
      financeUi.invoiceNotice = !refresh && !sameInvoiceOriginal(visible?.originalAttachment, desired)
        ? "The change was confirmed. The saved original has since changed."
        : desired ? "Original invoice saved." : "Original invoice removed.";
      financeUi.openInvoiceId = id;
      discardInvoiceOriginal();
      confirmed = true;
      if (refresh) await loadSavedInvoices(rerender, true);
    } catch (error) {
      if (!current()) return;
      if ([401, 403].includes(error.status)) {
        ++invoiceLoadGeneration;
        forgetDeniedFinance();
      } else if ([404, 409].includes(error.status)) {
        await refreshOriginalInvoice(draft, "The invoice changed. Review its current original before saving again.");
      } else if (!draft.attempt || [400, 413, 415].includes(error.status)) {
        draft.attempt = null;
        draft.error = error.message || "Choose a supported original invoice file.";
      } else {
        draft.error = "The save could not be confirmed. Retry the original change.";
      }
    } finally {
      if (draft.controller === controller) {
        draft.controller = null;
        draft.busy = false;
      }
      if (financeScopeCurrent(scope) && accountingMount?.isConnected && window.location.hash === draft.route && accountingTab === "overview") {
        await rerender();
        focusOriginalInvoice(id, confirmed || !invoiceOriginalDraft);
      }
    }
  }

  el.querySelector("[data-invoice-original-file]")?.addEventListener("change", async event => {
    const draft = invoiceOriginalDraft;
    if (event.target.dataset.invoiceOriginalFile !== draft?.id || !currentOriginal(draft) || draft.attempt || draft.busy) return;
    const file = event.target.files?.[0];
    if (!file) return;
    draft.file = null;
    try {
      validateFinanceReceiptFile(file);
      draft.file = file;
      draft.error = "";
    } catch (error) {
      draft.error = error.message?.replace("receipt file", "original file") || "Choose a supported invoice file.";
    }
    await rerender();
    if (currentOriginal(draft)) focusOriginalInvoice(draft.id);
  });

  const currentVoid = draft => draft && financeUi.invoiceVoidDraft === draft && canCreateInvoice(scope)
    && accountingMount?.isConnected && window.location.hash === draft.route && accountingTab === "overview";

  function focusInvoiceVoid(id, saved = false, invalidField = "") {
    const currentPanel = accountingMount?.querySelector("[data-saved-invoices]");
    const card = [...(currentPanel?.querySelectorAll("[data-saved-invoice]") || [])].find(node => node.dataset.savedInvoice === id);
    if (card) card.open = true;
    const form = card?.querySelector("[data-finance-invoice-void-form]");
    const invalid = invalidField && form?.elements.namedItem(invalidField);
    if (invalid) invalid.setAttribute("aria-invalid", "true");
    const target = invalid || (saved ? card?.querySelector("summary")
      : form?.querySelector('[name="voidedOn"]:not(:disabled), button[type="submit"]:not(:disabled)')
        || card?.querySelector('[data-act="invoice-void-open"]:not(:disabled)')
        || currentPanel?.querySelector('[data-act="invoice-void-retry"]:not(:disabled)'));
    (target || currentPanel?.querySelector("[data-invoice-status]"))?.focus({ preventScroll: true });
  }

  async function recordInvoiceVoid(draft) {
    if (!currentVoid(draft) || draft.busy) return;
    const tenant = currentTenantId(), id = draft.id;
    if (!draft.attempt) {
      const invoice = financeUi.invoices?.find(row => row.id === id);
      if (financeUi.invoiceState !== "ready" || !mayStartInvoiceVoid(invoice, scope) || hasActiveInvoicePayment(id)) return;
      const today = invoiceIssuanceToday();
      const dateValid = validInvoiceVoidedOn(draft.voidedOn, today, invoice.issuedOn);
      const reasonValid = validInvoiceVoidReason(draft.reason);
      if (!dateValid || !reasonValid) {
        draft.error = !dateValid
          ? invoice.issuedOn ? "Choose a void date from the recorded issue date through today in Chicago."
            : "Choose a valid void date through today in Chicago."
          : "Enter a reason of 1 to 500 characters.";
        await rerender();
        if (currentVoid(draft)) focusInvoiceVoid(id, false, !dateValid ? "voidedOn" : "reason");
        return;
      }
      draft.attempt = { voidedOn: draft.voidedOn, reason: draft.reason.trim(),
        expectedUpdatedAt: draft.expectedUpdatedAt, requestId: crypto.randomUUID() };
    }

    const controller = new AbortController();
    draft.controller = controller;
    draft.busy = true;
    draft.error = "";
    const current = () => currentVoid(draft) && draft.controller === controller && !controller.signal.aborted;
    watchAccountingEditorMount(draft, accountingMount, () => {
      if (financeUi.invoiceVoidDraft === draft && !currentVoid(draft)) interruptInvoiceVoid();
    });
    rerender();
    let saved = false;
    try {
      const attempt = draft.attempt;
      const result = await voidInvoiceOnServer(id, { ...attempt, signal: controller.signal });
      if (!current()) return;
      if (result?.ok !== true || result.tenant_id !== tenant || typeof result.replayed !== "boolean") {
        throw new Error("Invoice void could not be verified.");
      }
      const rows = savedInvoiceView({ ...result.document, ok: true, tenant_id: tenant }, tenant);
      const verified = rows.find(row => row.id === id);
      const acknowledged = result.invoice;
      if (!verified || acknowledged?.id !== id || verified.status !== "void" || acknowledged.status !== "void" ||
          verified.voidedOn !== attempt.voidedOn || verified.voidReason !== attempt.reason ||
          acknowledged.voidedOn !== verified.voidedOn || acknowledged.voidReason !== verified.voidReason ||
          acknowledged.updatedAt !== verified.updatedAt || result.appliedUpdatedAt !== verified.updatedAt ||
          result.appliedUpdatedAt === attempt.expectedUpdatedAt) {
        throw new Error("Invoice void could not be verified.");
      }
      ++invoiceLoadGeneration;
      applySavedInvoiceRows(rows, result.document.version);
      const currentInvoice = financeUi.invoices?.find(row => row.id === id);
      if (currentInvoice?.status !== "void" || currentInvoice.voidedOn !== attempt.voidedOn ||
          currentInvoice.voidReason !== attempt.reason) throw new Error("The saved invoice could not be verified.");
      discardInvoiceVoid();
      const position = filteredSavedInvoices().findIndex(row => row.id === id);
      financeUi.openInvoiceId = position < 0 ? "" : id;
      financeUi.invoicePage = position < 0 ? financeUi.invoicePage : Math.floor(position / savedInvoicePageSize);
      financeUi.invoiceNotice = `${currentInvoice.number} voided · ${attempt.voidedOn}`;
      saved = true;
    } catch (error) {
      if (!current()) return;
      if ([401, 403].includes(error.status)) {
        ++invoiceLoadGeneration;
        forgetDeniedFinance();
        financeUi.invoiceNotice = "Current workspace access is required to void an invoice.";
      } else if (error.status === 400) {
        draft.attempt = null;
        draft.error = error.message || "Check the void date and reason.";
      } else if (error.status === 404 || error.status === 409) {
        discardInvoiceVoid();
        const matched = error.code === "INVOICE_VOID_MATCHED_PAYMENTS";
        financeUi.invoiceNotice = matched ? "This invoice has a matched payment and is protected from voiding."
          : "The saved invoice changed. Refresh and review it before voiding.";
        if (matched) {
          financeUi.loadedTenant = "";
          if (isInvoiceCollectionStatus(financeUi.invoiceStatus)) financeUi.collectionLedger = null;
        }
        await loadSavedInvoices(rerender, true);
      } else {
        draft.error = "The save could not be confirmed. Retry the original void.";
      }
    } finally {
      if (draft.controller === controller) {
        draft.observer?.disconnect();
        draft.observer = null;
        draft.controller = null;
        draft.busy = false;
      }
      if (financeScopeCurrent(scope) && accountingMount?.isConnected && window.location.hash === draft.route && accountingTab === "overview") {
        await rerender();
        if (financeScopeCurrent(scope) && window.location.hash === draft.route) focusInvoiceVoid(id, saved);
      }
    }
  }

  const voidForm = el.querySelector("[data-finance-invoice-void-form]");
  if (voidForm) {
    const readVoidFields = draft => {
      draft.voidedOn = voidForm.elements.namedItem("voidedOn").value;
      draft.reason = voidForm.elements.namedItem("reason").value;
    };
    voidForm.addEventListener("input", event => {
      const draft = financeUi.invoiceVoidDraft;
      event.target.removeAttribute("aria-invalid");
      if (draft?.id === voidForm.dataset.id && currentVoid(draft) && !draft.attempt) readVoidFields(draft);
    });
    voidForm.addEventListener("submit", event => {
      event.preventDefault();
      const draft = financeUi.invoiceVoidDraft;
      if (!draft || draft.id !== voidForm.dataset.id || !currentVoid(draft)) return;
      if (!draft.attempt) readVoidFields(draft);
      void recordInvoiceVoid(draft);
    });
  }

  const currentIssuance = draft => financeUi.invoiceIssueDraft === draft && canCreateInvoice(scope) &&
    (draft.mode !== "historical" || canManageHistoricalIssueDates());
  function focusIssuance(id, saved = false) {
    const panel = accountingMount?.querySelector("[data-saved-invoices]");
    if (!panel?.isConnected) return;
    const card = [...panel.querySelectorAll("[data-saved-invoice]")].find(node => node.dataset.savedInvoice === id);
    if (card) card.open = true;
    const form = card?.querySelector("[data-finance-invoice-issue-form]");
    const target = saved ? card?.querySelector("summary")
      : form?.querySelector('[name="issuedOn"]:not(:disabled), button[type="submit"]:not(:disabled)')
        || card?.querySelector('[data-act="invoice-issue-open"]:not(:disabled), [data-act="invoice-issue-retry"]:not(:disabled)')
        || panel.querySelector('[data-invoice-issue-pending] [data-act="invoice-issue-retry"]:not(:disabled)');
    (target || panel.querySelector("[data-invoice-status]"))?.focus({ preventScroll: true });
  }

  async function recordIssuance(draft) {
    if (!draft || !currentIssuance(draft) || financeUi.invoiceState !== "ready" || draft.busy || draft.needsRefresh) return;
    const tenant = currentTenantId(), id = draft.id;
    const historical = draft.mode === "historical";
    if (!draft.attempt) {
      if (!validInvoiceIssuedOn(draft.issuedOn)) return;
      draft.attempt = {
        issuedOn: draft.issuedOn, expectedUpdatedAt: draft.expectedUpdatedAt, requestId: crypto.randomUUID(),
        ...(historical ? { mode: draft.mode } : {}),
      };
    }
    const { issuedOn } = draft.attempt;
    draft.error = "";
    draft.busy = true;
    rerender();
    let saved = false;
    try {
      const result = await recordInvoiceIssuedOnServer(id, draft.attempt);
      if (!currentIssuance(draft)) return;
      if (result?.ok !== true || result.tenant_id !== tenant) throw new Error("Invoice issuance could not be verified.");
      const rows = savedInvoiceView({ ...result.document, ok: true, tenant_id: tenant }, tenant);
      const verified = rows.find(row => row.id === id);
      if (!verified || result.invoice?.id !== id || verified.issuedOn !== issuedOn
        || result.invoice.issuedOn !== issuedOn || verified.status !== result.invoice.status
        || !result.replayed && verified.status !== (historical ? draft.expectedStatus : "sent")) throw new Error("Invoice issuance could not be verified.");
      ++invoiceLoadGeneration;
      applySavedInvoiceRows(rows, result.document.version);
      financeUi.invoiceIssueDraft = null;
      const position = filteredSavedInvoices().findIndex(row => row.id === id);
      financeUi.openInvoiceId = historical && position < 0 ? "" : id;
      if (!historical || position >= 0) financeUi.invoicePage = Math.floor(Math.max(0, position) / savedInvoicePageSize);
      financeUi.invoiceNotice = `Issue date recorded for ${verified.number} · ${issuedOn}`;
      saved = true;
    } catch (error) {
      if (!currentIssuance(draft)) return;
      if ([401, 403].includes(error.status)) {
        ++invoiceLoadGeneration;
        forgetDeniedFinance();
        financeUi.invoiceNotice = "Current workspace access is required to record an issue date.";
      } else if (error.status === 409) {
        draft.attempt = null;
        draft.error = historical ? "The saved invoice changed. Review the latest details before saving its issue date."
          : "The saved invoice changed. Refresh and review it before recording an issue date.";
        if (historical) draft.needsRefresh = true;
        await loadSavedInvoices(rerender, true);
        if (historical || !currentIssuance(draft)) return;
        const invoice = financeUi.invoices?.find(row => row.id === id);
        if (canRecordInvoiceIssuance(invoice)) draft.expectedUpdatedAt = invoice.updatedAt;
        else if (financeUi.invoiceState === "ready") {
          financeUi.invoiceIssueDraft = null;
          financeUi.invoiceNotice = draft.error;
        }
      } else if (error.status >= 400 && error.status < 500 && ![408, 425, 429].includes(error.status)) {
        draft.attempt = null;
        draft.error = error.message || "The issue date could not be recorded.";
      } else draft.error = historical ? "The save could not be confirmed. Retry the original issue date."
        : "The save could not be confirmed. Retry the original issuance.";
    } finally {
      if (financeScopeCurrent(scope)) {
        draft.busy = false;
        await rerender();
        if (financeScopeCurrent(scope)) focusIssuance(id, saved);
      }
    }
  }

  const issueForm = el.querySelector("[data-finance-invoice-issue-form]");
  if (issueForm) {
    const dateField = issueForm.elements.namedItem("issuedOn");
    dateField?.addEventListener("input", () => {
      const draft = financeUi.invoiceIssueDraft;
      if (draft?.id === issueForm.dataset.id && currentIssuance(draft) && !draft.attempt) draft.issuedOn = dateField.value;
    });
    issueForm.addEventListener("submit", event => {
      event.preventDefault();
      const draft = financeUi.invoiceIssueDraft;
      if (!draft || draft.id !== issueForm.dataset.id || !currentIssuance(draft)) return;
      if (!draft.attempt && dateField) draft.issuedOn = dateField.value;
      void recordIssuance(draft);
    });
  }

  el.querySelectorAll("[data-finance-receipt-download], [data-invoice-payment-receipt-download]").forEach(button => {
    button.onclick = async () => {
      const id = button.dataset.financeReceiptDownload || button.dataset.invoicePaymentReceiptDownload;
      const receipt = financeUi.receipts.get(id);
      const current = () => el.isConnected && financeScopeCurrent(scope) && !financeUi.denied
        && financeManager() && financeUi.receipts.get(id)?.id === receipt?.id;
      try {
        await downloadFinanceReceipt(button, id, receipt, currentTenantId(), current);
      } catch (error) {
        if (current()) {
          financeUi.notice = error.message || "The receipt could not be downloaded.";
          rerender();
        }
      }
    };
  });

  const receiptForm = el.querySelector("[data-finance-receipt-form]");
  if (receiptForm) {
    const updateReceiptDraft = () => {
      const draft = financeUi.receiptDraft;
      const fields = new FormData(receiptForm);
      Object.assign(draft, { reference: String(fields.get("reference") || ""), url: String(fields.get("url") || ""), error: "" });
      return draft;
    };
    receiptForm.oninput = event => {
      if (!financeScopeCurrent(scope) || financeUi.busy || event.target.matches("[data-finance-receipt-file-input], [data-finance-receipt-remove-file]")) return;
      updateReceiptDraft();
    };
    receiptForm.onchange = event => {
      if (!writable()) return;
      const field = event.target;
      const draft = updateReceiptDraft();
      if (field.matches("[data-finance-receipt-file-input]") && field.files?.[0]) {
        const file = field.files[0];
        try {
          validateFinanceReceiptFile(file);
          draft.attachmentFile = file;
          draft.removeAttachment = false;
        } catch (error) {
          draft.error = error.message;
        }
      } else if (field.matches("[data-finance-receipt-remove-file]")) {
        draft.removeAttachment = field.checked;
        if (field.checked) draft.attachmentFile = null;
      } else {
        return;
      }
      const selector = field.matches("[data-finance-receipt-file-input]")
        ? "[data-finance-receipt-file-input]" : "[data-finance-receipt-remove-file]";
      rerender();
      el.querySelector(selector)?.focus({ preventScroll: true });
    };
    receiptForm.onsubmit = async event => {
      event.preventDefault();
      if (!writable()) return;
      const draft = updateReceiptDraft();
      const reference = (draft.reference.trim() || draft.attachmentFile?.name || "").replace(/\s+/g, " ");
      const url = financeReceiptLink(draft.url.trim());
      if (!reference || (draft.url.trim() && !url)) {
        draft.error = reference ? "Use a valid HTTPS receipt link." : "Enter a receipt reference.";
        rerender();
        return;
      }
      financeUi.busy = true;
      rerender();
      try {
        const encoded = draft.attachmentFile ? await encodeFinanceReceiptFile(draft.attachmentFile) : null;
        if (!financeScopeCurrent(scope) || !financeManager() || financeUi.denied || financeUi.receiptDraft !== draft) return;
        const attachment = encoded?.attachment ?? (draft.removeAttachment ? null : undefined);
        const payload = await saveServerFinanceReceipt(draft.transactionId, { receiptId: draft.receiptId, reference, url, attachment });
        if (!financeScopeCurrent(scope)) return;
        const ledger = financePayload(payload, currentTenantId());
        const row = ledger.transactions.find(item => item.id === draft.transactionId && !item.voidedAt && !item.testMode);
        const saved = financeReceiptView(row?.receipt);
        const savedFile = saved?.attachment;
        const fileConfirmed = encoded
          ? savedFile?.fileName === encoded.attachment.file_name && savedFile.mediaType === encoded.attachment.media_type
            && savedFile.byteLength === draft.attachmentFile.size && (!encoded.sha256 || savedFile.sha256 === encoded.sha256)
          : !draft.removeAttachment || !savedFile;
        if (!fileConfirmed || !saved || saved.id !== payload.receipt?.id || saved.reference !== reference || saved.url !== url) {
          throw new Error("The receipt could not be confirmed. Refresh to check the ledger.");
        }
        applyServerFinanceDocument(ledger, ws);
        financeUi.receiptDraft = null;
        financeUi.notice = "Receipt saved.";
      } catch (error) {
        if (!financeScopeCurrent(scope)) return;
        if ([401, 403].includes(error?.status)) {
          forgetDeniedFinance();
          financeUi.notice = "Current workspace access is required to save a receipt.";
        } else {
          draft.error = error instanceof Error ? error.message : "The receipt could not be confirmed.";
        }
      } finally {
        if (financeScopeCurrent(scope)) {
          financeUi.busy = false;
          rerender();
          const document = el.ownerDocument;
          (financeUi.receiptDraft ? document.getElementById("finance-receipt-reference") : document.querySelector("[data-finance-receipts]"))?.focus({ preventScroll: true });
        }
      }
    };
  }
  const readDraft=form=>Object.fromEntries(["date","description","direction","amount","currency","category","account"].map(key=>[key,String(new FormData(form).get(key)||"")]));
  async function saveImport() {
    if(!writable()||!financeUi.pendingImport)return;
    const pending=financeUi.pendingImport;financeUi.busy=true;financeUi.notice="Importing the original CSV…";rerender();
    try {const payload=await importServerFinanceLedger(pending);if(!financeScopeCurrent(scope))return;financePayload(payload,ws);applyServerFinanceDocument(payload.document,ws);financeUi.pendingImport=null;financeUi.notice=`Imported ${payload.batch?.created||0}; skipped ${payload.batch?.duplicates||0} duplicates.`;pushActivity("Accounting Ledger","imported the reviewed CSV records.",ws);}
    catch(error){if(financeScopeCurrent(scope)){financeUi.state="error";financeUi.notice=error instanceof Error?error.message:"CSV import could not be confirmed. Retry the saved ledger first.";}}
    finally{if(financeScopeCurrent(scope)){financeUi.busy=false;rerender();}}
  }
  const ensureAccount = (name) => {
    const finance = financeNow();
    const label = (name || "Manual ledger").trim().slice(0, 80);
    if (!finance.accounts.some((account) => account.ws === ws && account.name.toLowerCase() === label.toLowerCase())) {
      finance.accounts.unshift({ id: uid("acct"), ws, name: label, type: "manual", institution: "", status: "manual", lastSync: null });
    }
    return label;
  };
  const form = el.querySelector("[data-finance-form]");
  if (form) {
    form.addEventListener("input",()=>{if(financeScopeCurrent(scope)&&!financeUi.pendingTransaction)financeUi.manualDraft=readDraft(form);});
    if(financeUi.pendingTransaction)form.querySelectorAll("input,select").forEach(input=>input.disabled=true);
    form.onsubmit = async (event) => {
      event.preventDefault();
      if(!writable())return;
      if(!financeUi.pendingTransaction)financeUi.manualDraft=readDraft(form);
      const rawAmount = Number(financeUi.manualDraft?.amount);
      if (!Number.isFinite(rawAmount) || rawAmount <= 0) return;
      const direction = financeUi.manualDraft?.direction === "expense" ? -1 : 1;
      const account = ensureAccount(String(financeUi.manualDraft?.account || "Manual ledger"));
      const localId = uid("txn");
      const transaction = financeUi.pendingTransaction?.transaction || {
        date: financeDate(financeUi.manualDraft?.date),
        description: String(financeUi.manualDraft?.description || "Manual transaction").slice(0, 160),
        amountMinor: Math.round(direction * rawAmount * 100),
        currency: String(financeUi.manualDraft?.currency || "USD").toUpperCase(),
        category: String(financeUi.manualDraft?.category || "Uncategorized"),
        account,
        source: "manual",
        sourceReference: `manual:${localId}`,
        testMode: false,
      };
      financeUi.pendingTransaction={transaction};
      if (!serverBacked) {
        financeUi.notice = "Sign in before recording accounting data so it can be saved and recovered.";
        rerender();
        return;
      }
      financeUi.notice = "Recording transaction…";
      financeUi.busy=true;
      rerender();
      try {
        const payload = await createServerFinanceTransaction(transaction);
        if(!financeScopeCurrent(scope))return;financePayload(payload,ws);
        applyServerFinanceDocument(payload.document, ws);
        financeUi.pendingTransaction=null;financeUi.manualDraft=null;
        financeUi.notice = payload.duplicate ? "Duplicate transaction skipped." : "Transaction saved in the server ledger.";
        pushActivity("Accounting Ledger", `recorded a ${direction > 0 ? "cash-in" : "cash-out"} transaction: ${moneySigned(direction * rawAmount)}.`, ws);
      } catch (error) {
        if(!financeScopeCurrent(scope))return;financeUi.state="error";
        financeUi.notice = error instanceof Error ? error.message : "Transaction could not be recorded.";
      }
      if(financeScopeCurrent(scope)){financeUi.busy=false;rerender();}
    };
  }
  const importInput = el.querySelector("[data-finance-import]");
  if (importInput) {
    importInput.onchange = async () => {
      if(!writable())return;
      const file = importInput.files?.[0];
      if (!file) return;
      let text, rows;
      try {
        text = await file.text();
        if (!writable()) return;
        rows = parseFinanceCsv(text, ws);
        if (!rows.length) throw new Error("The CSV contains no transaction amounts to import.");
      } catch (error) {
        if (financeScopeCurrent(scope)) {
          financeUi.notice = error instanceof Error ? error.message : "The CSV could not be read.";
          rerender();
        }
        return;
      }
      if (!serverBacked) {
        financeUi.notice = "Sign in before importing accounting data so duplicate protection and recovery stay active.";
        rerender();
        return;
      }
      const key = await financeContentKey(text);
      if(!writable())return;
      financeUi.pendingImport={
          idempotencyKey: `csv:${key}`,
          sourceName: file.name,
          transactions: rows.map((transaction) => ({
            date: transaction.date,
            description: transaction.description,
            amountMinor: Math.round(transaction.amount * 100),
            currency: transaction.currency,
            category: transaction.category,
            account: transaction.account,
            sourceReference: transaction.externalId,
            testMode: false,
          })),
      };await saveImport();
    };
  }
  el.querySelectorAll("[data-act='delete-tx']").forEach((button) => {
    button.onclick = async (event) => {
      event.preventDefault();
      event.stopPropagation();
      if(!writable())return;
      const id = event.currentTarget?.dataset?.id || button.getAttribute("data-id") || "";
      const tx = (financeNow().transactions || []).find((item) => String(item.id) === id);
      if (tx && !confirm(`Void "${tx.description}" (${moneySigned(tx.amount)})? It will leave actual totals but remain in the audit history.`)) return;
      if (!serverBacked) {
        financeUi.notice = "Sign in before changing accounting records.";
        rerender();
        return;
      }
      try {
        financeUi.busy=true;
        const payload = await voidServerFinanceTransaction(id);
        if(!financeScopeCurrent(scope))return;financePayload(payload,ws);
        applyServerFinanceDocument(payload.document, ws);
        financeUi.notice = "Transaction voided; its audit history was preserved.";
        if (tx) pushActivity("Accounting Ledger", `voided a transaction: ${tx.description} (${moneySigned(tx.amount)}).`, ws);
      } catch (error) {
        if(!financeScopeCurrent(scope))return;financeUi.state="error";
        financeUi.notice = error instanceof Error ? error.message : "Transaction could not be voided.";
      }
      if(financeScopeCurrent(scope)){financeUi.busy=false;rerender();}
    };
  });
  bindActions(el, {
    "finance-expense-link-open": async (id, button) => {
      if (!button.isConnected || !writable() || financeUi.expenseLinkDraft?.busy || financeUi.expenseLinkDraft?.attempt) return;
      const row = financeUi.paymentTransactions.get(id);
      if (!canLinkExpenseProject(row, tenant, overview.today) &&
          !(expenseProjectView(row, tenant) && canEditExpenseProject(row, tenant))) return;
      closeFinanceExpenseLink();
      const draft = { transactionId: id, search: "", choices: [], projectsState: "idle", busy: false, error: "" };
      showLatestExpenseLink(draft, row);
      if (draft.canAssign) draft.projectsState = "loading";
      financeUi.expenseLinkDraft = draft;
      watchFinanceExpenseLinkMount(draft, expenseMount, scope);
      await rerender();
      if (!currentExpenseLink(draft)) return;
      expenseLinkForm()?.scrollIntoView({ block: "nearest" });
      focusExpenseLink(draft);
      if (draft.canAssign) void loadExpenseLinkProjects(draft);
    },
    "finance-expense-link-cancel": async (_id, button) => {
      const draft = financeUi.expenseLinkDraft;
      if (!button.isConnected || !currentExpenseLink(draft) || draft.busy || draft.attempt) return;
      closeFinanceExpenseLink();
      await rerender();
      focusExpenseLink(draft);
    },
    "finance-expense-link-remove": (_id, button) => {
      if (button.isConnected) void writeExpenseProjectLink(financeUi.expenseLinkDraft, null);
    },
    "finance-expense-link-reload": (_id, button) => {
      if (button.isConnected) void reloadExpenseLink(financeUi.expenseLinkDraft);
    },
    "finance-expense-link-retry-projects": (_id, button) => {
      if (button.isConnected) void loadExpenseLinkProjects(financeUi.expenseLinkDraft);
    },
    "finance-expense-open": async () => {
      if (!writable() || financeUi.expenseDraft || jobExpensePending) return;
      const draft = makeFinanceExpenseDraft(currency, overview.today);
      financeUi.expenseDraft = draft;
      watchFinanceExpenseMount(draft, expenseMount, scope);
      await rerender();
      if (!currentExpense(draft)) return;
      focusExpense("[data-finance-expense-form] input[name=description]");
      if (draft.projectsState) void loadExpenseProjects(draft);
    },
    "finance-expense-retry-project": async (_id, button) => {
      const draft = financeUi.expenseDraft;
      if (!button.isConnected || !currentExpense(draft) || !canStartExpense(draft) ||
          draft.busy || draft.attempt || draft.projectsController || !draft.pinnedProjectId) return;
      draft.projectsState = "loading";
      draft.error = "";
      await rerender();
      if (!currentExpense(draft)) return;
      focusExpense("[data-finance-expense-form] input[name=description]");
      void loadExpenseProjects(draft);
    },
    "finance-expense-cancel": async () => {
      const draft = financeUi.expenseDraft;
      if (!currentExpense(draft) || draft.busy || draft.attempt) return;
      closeFinanceExpense();
      await rerender();
      if (financeScopeCurrent(scope) && expenseMount.isConnected) focusExpense("[data-act=finance-expense-open]");
    },
    "finance-expense-clear-file": async () => {
      const draft = financeUi.expenseDraft;
      if (!currentExpense(draft) || draft.busy || draft.attempt) return;
      draft.attachmentFile = null;
      draft.fileError = "";
      draft.error = "";
      await rerender();
      if (currentExpense(draft)) focusExpense("[data-finance-expense-form] input[type=file]");
    },
    "invoice-match-edit": id => {
      if (!canWriteMatch() || financeUi.invoiceMatchDraft?.attempt) return;
      const transaction = financeUi.paymentTransactions.get(id);
      if (!canMatchInvoicePayment(transaction) || transaction.invoiceMatch) return;
      financeUi.invoiceMatchDraft = makeMatchDraft(id, transaction);
      rerender();
      focusMatch(id);
    },
    "invoice-match-remove": id => {
      if (!canWriteMatch(null) || financeUi.invoiceMatchDraft?.attempt && financeUi.invoiceMatchDraft.transactionId !== id) return;
      const transaction = financeUi.paymentTransactions.get(id);
      const previous = financeUi.invoiceMatchDraft?.transactionId === id ? financeUi.invoiceMatchDraft : null;
      if (!transaction || (!transaction.invoiceMatch && !previous?.attempt)) return;
      financeUi.invoiceMatchDraft = previous || makeMatchDraft(id, transaction);
      void writeInvoiceMatch(financeUi.invoiceMatchDraft, null);
    },
    "invoice-match-retry": id => {
      const draft = financeUi.invoiceMatchDraft;
      if (draft?.transactionId === id && draft.attempt) void writeInvoiceMatch(draft, draft.attempt.invoiceId);
    },
    "invoice-match-cancel": id => {
      const draft = financeUi.invoiceMatchDraft;
      if (!financeScopeCurrent(scope) || financeUi.busy || draft?.transactionId !== id || draft.attempt) return;
      financeUi.invoiceMatchDraft = null;
      rerender();
      focusMatch(id);
    },
    "receipt-edit": id => {
      if (!writable()) return;
      const transaction = ledger.find(row => row.id === id);
      if (!transaction) return;
      const receipt = financeUi.receipts.get(id);
      financeUi.receiptDraft = {
        transactionId: id, description: transaction.description, receiptId: receipt?.id ?? null,
        reference: receipt?.reference ?? "", url: receipt?.url ?? "", attachment: receipt?.attachment ?? null,
        attachmentFile: null, removeAttachment: false, error: "",
      };
      rerender();
      el.ownerDocument.getElementById("finance-receipt-reference")?.focus();
    },
    "receipt-clear-file": () => {
      const draft = financeUi.receiptDraft;
      if (!writable() || !draft?.attachmentFile) return;
      draft.attachmentFile = null;
      draft.error = "";
      rerender();
      el.querySelector("[data-finance-receipt-file-input]")?.focus({ preventScroll: true });
    },
    "receipt-cancel": () => {
      if (!financeScopeCurrent(scope) || financeUi.busy) return;
      financeUi.receiptDraft = null;
      rerender();
      el.ownerDocument.querySelector("[data-finance-receipts]")?.focus({ preventScroll: true });
    },
    "invoice-record-payment": id => {
      if (!writable() || financeUi.invoiceState !== "ready" || financeUi.invoiceVoidDraft?.id === id) return;
      const active = financeUi.invoicePaymentDraft;
      if (active) {
        const owner = el.ownerDocument;
        financeUi.openInvoiceId = active.invoiceId;
        if (!filteredSavedInvoices().some(row => row.id === active.invoiceId)) {
          financeUi.invoiceSearch = "";
          const invoice = financeUi.invoices?.find(row => row.id === active.invoiceId);
          if (invoice && !invoiceMatchesStatus(invoice)) financeUi.invoiceStatus = "all";
        }
        const index = filteredSavedInvoices().findIndex(row => row.id === active.invoiceId);
        financeUi.invoicePage = Math.floor(Math.max(0, index) / 20);
        rerender();
        const card = [...owner.querySelectorAll("[data-saved-invoice]")].find(row => row.dataset.savedInvoice === active.invoiceId);
        card?.scrollIntoView({ block: "nearest" });
        focusRecording(active.invoiceId);
        return;
      }
      const invoice = financeUi.invoices?.find(row => row.id === id);
      if (!invoice || invoice.status === "void" || !(invoicePaymentsForView?.get(id)?.balanceMinor > 0)) return;
      financeUi.invoiceNotice = "";
      financeUi.openInvoiceId = id;
      financeUi.invoicePaymentDraft = {
        invoiceId: id, currency: invoice.currency, expectedUpdatedAt: invoice.updatedAt,
        amount: "", receivedOn: "", account: "", receiptReference: "",
        attachmentFile: null, attachmentPreview: null, attempt: null, busy: false, controller: null, error: "", route: window.location.hash,
      };
      rerender();
      focusRecording(id);
    },
    "invoice-record-payment-preview-file": (id, button) => {
      const draft = financeUi.invoicePaymentDraft;
      const blob = draft?.attachmentPreview?.blob;
      if (!blob || draft.invoiceId !== id || !currentRecording(draft) || draft.busy || draft.attempt || button.disabled) return;
      const status = button.closest("form")?.querySelector("[data-invoice-record-payment-preview-status]");
      if (!status) return;
      status.textContent = "";
      try {
        const url = URL.createObjectURL(blob);
        const link = button.ownerDocument.createElement("a");
        link.href = url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        try { link.click(); } finally { window.setTimeout(() => URL.revokeObjectURL(url), 30000); }
      } catch (error) {
        status.textContent = error.message || "The receipt preview is unavailable.";
      }
    },
    "invoice-record-payment-clear-file": id => {
      const draft = financeUi.invoicePaymentDraft;
      if (draft?.invoiceId !== id || !currentRecording(draft) || draft.busy || draft.attempt) return;
      draft.attachmentFile = null;
      draft.attachmentPreview = null;
      draft.error = "";
      rerender();
      el.ownerDocument.querySelector("[data-invoice-record-payment-file]")?.focus({ preventScroll: true });
    },
    "invoice-record-payment-cancel": id => {
      const draft = financeUi.invoicePaymentDraft;
      if (draft?.invoiceId !== id || !currentRecording(draft) || draft.busy || draft.attempt) return;
      financeUi.invoicePaymentDraft = null;
      rerender();
      focusRecording(id);
    },
    "invoice-void-open": async id => {
      if (financeUi.invoiceVoidDraft || financeUi.invoiceState !== "ready") return;
      const invoice = financeUi.invoices?.find(row => row.id === id);
      if (!mayStartInvoiceVoid(invoice, scope) || hasActiveInvoicePayment(id)) return;
      const draft = { id, voidedOn: invoiceIssuanceToday(), expectedUpdatedAt: invoice.updatedAt, reason: "",
        attempt: null, error: "", busy: false, controller: null, observer: null,
        originStatus: financeUi.invoiceStatus, route: window.location.hash };
      financeUi.invoiceVoidDraft = draft;
      financeUi.invoiceNotice = "";
      financeUi.openInvoiceId = id;
      await rerender();
      if (currentVoid(draft)) focusInvoiceVoid(id);
    },
    "invoice-void-retry": id => {
      const draft = financeUi.invoiceVoidDraft;
      if (draft?.id === id && draft.attempt) {
        draft.route = window.location.hash;
        void recordInvoiceVoid(draft);
      }
    },
    "invoice-void-cancel": async id => {
      const draft = financeUi.invoiceVoidDraft;
      if (draft?.id !== id || !currentVoid(draft) || draft.attempt || draft.busy) return;
      discardInvoiceVoid();
      await rerender();
      if (financeScopeCurrent(scope) && window.location.hash === draft.route) focusInvoiceVoid(id);
    },
    "invoice-issue-open": async id => {
      if (financeUi.invoiceVoidDraft?.id === id || !canCreateInvoice(scope) || financeUi.invoiceState !== "ready" || invoiceDraft?.existing?.id === id
        || financeUi.invoiceIssueDraft?.attempt || financeUi.invoiceIssueDraft?.busy) return;
      const invoice = financeUi.invoices?.find(row => row.id === id);
      const historical = canManageHistoricalIssueDates() && canRecordHistoricalInvoiceIssuance(invoice);
      if (!historical && !canRecordInvoiceIssuance(invoice)) return;
      const explicitDate = historical || (currentTenantId() === "client-chicagoshots" && invoice.source === "document_analysis");
      const draft = {
        id, issuedOn: explicitDate ? "" : invoiceIssuanceToday(), expectedUpdatedAt: invoice.updatedAt,
        attempt: null, error: "", busy: false,
        ...(historical ? { mode: "historical", expectedStatus: invoice.status } : {}),
      };
      financeUi.invoiceIssueDraft = draft;
      financeUi.openInvoiceId = id;
      await rerender();
      if (currentIssuance(draft)) focusIssuance(id);
    },
    "invoice-issue-retry": id => {
      const draft = financeUi.invoiceIssueDraft;
      if (draft?.id === id && draft.attempt) void recordIssuance(draft);
    },
    "invoice-issue-cancel": async id => {
      const draft = financeUi.invoiceIssueDraft;
      if (draft?.id !== id || !currentIssuance(draft) || draft.attempt || draft.busy) return;
      financeUi.invoiceIssueDraft = null;
      await rerender();
      if (financeScopeCurrent(scope)) focusIssuance(id);
    },
    "invoice-project-link": id => {
      if (financeUi.invoiceState !== "ready") return;
      openInvoiceProjectLink(financeUi.invoices.find(row => row.id === id), el.querySelector("[data-saved-invoices]"), rerender, scope, { onLogCompletedWork });
    },
    "invoice-edit": id => {
      if (!canCreateInvoice(scope) || financeUi.invoiceState !== "ready" || financeUi.invoiceIssueDraft ||
          financeUi.invoiceVoidDraft?.id === id) return;
      if (invoiceDraft?.mount.isConnected) {
        invoiceDraft.composer?.focus();
        return;
      }
      const invoice = financeUi.invoices?.find(row => row.id === id);
      if (canRecordInvoiceIssuance(invoice)) {
        financeUi.openInvoiceId = id;
        beginInvoiceDraft(el.querySelector("[data-saved-invoices]"), rerender, {
          existing: invoice, matchedMinor: payments?.get(id)?.matchedMinor ?? 0,
        });
      }
    },
    "invoice-compose": () => {
      if (invoiceDraft?.mount.isConnected) invoiceDraft.composer?.focus();
      else beginInvoiceDraft(el.querySelector("[data-saved-invoices]"), rerender);
    },
    "invoice-import": (_id, button) => {
      if (!canImportCustomerInvoice(scope) || invoiceImportReading || invoiceOriginalDraft) return;
      if (invoiceDraft) invoiceDraft.composer?.focus();
      else button.closest("[data-saved-invoices]")?.querySelector("[data-invoice-import-file]")?.click();
    },
    "invoice-original-select": id => void openOriginalInvoiceEditor(id),
    "invoice-original-remove": id => void openOriginalInvoiceEditor(id, true),
    "invoice-original-browse": (id, button) => {
      const draft = invoiceOriginalDraft;
      if (draft?.id !== id || !currentOriginal(draft) || draft.attempt || draft.busy) return;
      button.closest("[data-invoice-original-editor]")?.querySelector("[data-invoice-original-file]")?.click();
    },
    "invoice-original-save": id => void saveOriginalInvoice(id),
    "invoice-original-cancel": async id => {
      const draft = invoiceOriginalDraft;
      if (draft?.id !== id || !currentOriginal(draft) || draft.busy) return;
      if (draft.attempt) {
        await refreshOriginalInvoice(draft, "Check the current original before making another change.");
        return;
      }
      discardInvoiceOriginal();
      await rerender();
      if (financeScopeCurrent(scope) && window.location.hash === draft.route) focusOriginalInvoice(id, true);
    },
    "invoice-original-download": async (id, button) => {
      const route = window.location.hash, tenant = currentTenantId();
      const invoice = financeUi.invoices?.find(row => row.id === id);
      const original = financeReceiptAttachmentView(invoice?.originalAttachment);
      const current = () => button.isConnected && window.location.hash === route && accountingTab === "overview" &&
        canManageInvoiceOriginal(invoice, scope) && sameInvoiceOriginal(original,
          financeUi.invoices?.find(row => row.id === id)?.originalAttachment);
      if (!original || button.disabled || !current()) return;
      button.disabled = true;
      try {
        const blob = await readInvoiceOriginalFile(id, original, tenant);
        if (current()) downloadFinanceBlob(button.ownerDocument, blob, original.fileName);
      } catch (error) {
        if (!current()) return;
        if ([401, 403].includes(error.status)) {
          ++invoiceLoadGeneration;
          forgetDeniedFinance();
        } else {
          financeUi.openInvoiceId = id;
          financeUi.invoiceNotice = error.message || "The original invoice could not be downloaded.";
        }
        await rerender();
        if (financeScopeCurrent(scope) && window.location.hash === route) focusOriginalInvoice(id, true);
      } finally {
        if (button.isConnected) button.disabled = false;
      }
    },
    "invoice-email-prepare": (id, button) => openInvoiceEmail(id, button),
    "invoice-payment-reminder": (id, button) => openInvoiceEmail(id, button, "reminder"),
    "invoice-open-linked-project": (id, button) => void openLinkedInvoiceProject(id, button),
    "invoice-print": (id) => {
      if (!financeScopeCurrent(scope) || financeUi.denied) return;
      const invoice = financeUi.invoices?.find(row => row.id === id);
      if (invoice) openInvoicePrintable(invoice, wsName(ws));
    },
    "invoice-refresh": () => {
      if (!financeScopeCurrent(scope) || financeUi.invoiceState === "loading") return;
      if (usesMatchedPaymentStatus(financeUi.invoiceStatus)) financeUi.collectionLedger = null;
      void loadSavedInvoices(rerender, true);
    },
    "invoice-open-balance": () => {
      if (!canCreateInvoice(scope) || !selectSavedInvoiceStatus("open-balance", { refresh: true })) return;
      rerender();
      el.ownerDocument.querySelector("[data-invoice-status]")?.focus();
    },
    "invoice-view-paid": async id => {
      if (!canCreateInvoice(scope) || savedCollectionBalances().paidInvoiceId !== id || !selectSavedInvoiceStatus("all")) return;
      financeUi.openInvoiceId = id;
      financeUi.invoicePage = Math.floor(Math.max(0, filteredSavedInvoices().findIndex(row => row.id === id)) / savedInvoicePageSize);
      await rerender();
      if (financeScopeCurrent(scope)) focusRecording(id, true);
    },
    "invoice-overdue-refresh": () => {
      if (!canCreateInvoice(scope) || !isInvoiceCollectionStatus(financeUi.invoiceStatus)) return;
      refreshSavedInvoiceStatus();
      rerender();
    },
    "tx-prev": () => { if (financeScopeCurrent(scope) && page > 0) { financeUi.txPage = page - 1; rerender(); } },
    "tx-next": () => { if (financeScopeCurrent(scope) && (page + 1) * pageSize < filtered.length) { financeUi.txPage = page + 1; rerender(); } },
    "invoice-newer":()=>{if(financeScopeCurrent(scope)&&financeUi.invoicePage>0){financeUi.invoicePage--;rerender();}},
    "invoice-older":()=>{if(financeScopeCurrent(scope)&&(financeUi.invoicePage+1)*savedInvoicePageSize<filteredSavedInvoices().length){financeUi.invoicePage++;rerender();}},
    "finance-refresh": async () => {
      if (!financeScopeCurrent(scope) || financeUi.busy || ledgerState === "loading") return;
      if (expenseReview) expenseReviews.delete(expenseMount);
      if (usesMatchedPaymentStatus(financeUi.invoiceStatus)) financeUi.collectionLedger = null;
      financeUi.loadedTenant = "";
      await loadAuthoritativeFinance(ws, rerender, { migrateLegacy: !expenseReview });
    },
    "reconcile-tx": async (id) => {
      if(!writable())return;
      try {
        financeUi.busy=true;
        const payload = await reconcileServerFinanceTransaction(id, "reconciled");
        if(!financeScopeCurrent(scope))return;financePayload(payload,ws);
        applyServerFinanceDocument(payload.document, ws);
        financeUi.notice = "Transaction marked reconciled with actor and time recorded.";
      } catch (error) {
        if(!financeScopeCurrent(scope))return;financeUi.state="error";
        financeUi.notice = error instanceof Error ? error.message : "Transaction could not be reconciled.";
      }
      if(financeScopeCurrent(scope)){financeUi.busy=false;rerender();}
    },
    "finance-retry-import":()=>void saveImport(),
    connector: async (id) => {
      if(!writable()||!financeUi.connectors?.some(row=>row.id==="finance-"+id&&["available","connected"].includes(row.state)))return;
      const finance = financeNow();
      let connector = finance.connectors.find((item) => item.ws === ws && item.id === id);
      if (!connector) {
        const definition = FINANCE_CONNECTORS.find((item) => item.id === id);
        if (!definition) return;
        connector = { ...definition, ws };
        finance.connectors.push(connector);
      }
      if (readOnly) {
        financeUi.notice = "Owner or admin access is required to connect accounting accounts.";
        rerender();
        return;
      }
      financeUi.notice = `Opening ${connector.name} connection…`;
      rerender();
      try {
        const payload = await requestAccountingConnection(id,scope);
        if(!financeScopeCurrent(scope))return;
        // rerender() normalizes and replaces the finance document, so reacquire
        // the current connector instead of mutating the pre-render reference.
        const currentFinance = financeNow();
        let currentConnector = currentFinance.connectors.find((item) => item.ws === ws && item.id === id);
        if (!currentConnector) {
          const definition = FINANCE_CONNECTORS.find((item) => item.id === id);
          if (!definition) return;
          currentConnector = { ...definition, ws };
          currentFinance.connectors.push(currentConnector);
        }
        currentConnector.status = payload.state === "connected" ? "connected" : "requested";
        currentConnector.requestedAt = payload.request?.requestedAt || new Date().toISOString();
        financeUi.notice = payload.customerMessage || "Secure provider sign-in opened. Finish approval, then refresh connection status.";
        pushActivity("Accounting Ledger", `${currentConnector.name} connection requested.`, ws);
        store.save();
      } catch (error) {
        if(!financeScopeCurrent(scope))return;
        financeUi.notice = error instanceof Error ? error.message : "The secure connection could not start.";
      }
      rerender();
    },
    "accounting-export": (_id, button) => startAccountingExport(button, scope, overview.today),
    export: (id, btn) => {
      if(!financeScopeCurrent(scope)||financeUi.state!=="ready")return;
      const header = "date,description,amount,currency,category,account,source";
      const csvCell = value => {
        const text = String(value ?? "").replace(/[\r\n]+/g, " ");
        const safeText = typeof value === "string" && /^[\s]*[=+@-]/u.test(text) ? "'" + text : text;
        return '"' + safeText.replace(/"/g, '""') + '"';
      };
      const rows = ledger.map(tx => [tx.date, tx.description, tx.amount, tx.currency || "USD", tx.category, tx.account, tx.source].map(csvCell).join(","));
      const url = URL.createObjectURL(new Blob([[header, ...rows].join("\r\n")], { type: "text/csv;charset=utf-8" }));
      const download = document.createElement("a");
      download.href = url;
      download.download = "phantomforce-ledger-" + overview.today + ".csv";
      download.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
  });
  el.querySelector("[data-invoice-status]")?.addEventListener("change", event => {
    const status = event.target.value;
    if (!financeScopeCurrent(scope) || financeUi.denied || !canSelectInvoiceStatus(status)) return;
    financeUi.invoiceStatus = status;
    financeUi.invoiceAge = "all";
    financeUi.invoicePage = 0;
    if (financeUi.invoiceVoidDraft && !financeUi.invoiceVoidDraft.attempt) discardInvoiceVoid();
    if (isInvoiceCollectionStatus(status)) refreshSavedInvoiceStatus();
    rerender();
    el.ownerDocument.querySelector("[data-invoice-status]")?.focus({ preventScroll: true });
  });
  el.querySelector("[data-invoice-age]")?.addEventListener("change", event => {
    const age = event.target.value;
    if (!canCreateInvoice(scope) || financeUi.invoiceStatus !== "open-balance" ||
        (age !== "all" && !RECEIVABLE_AGE_BANDS.some(band => band.id === age))) return;
    financeUi.invoiceAge = age;
    financeUi.invoicePage = 0;
    const draft = financeUi.invoiceVoidDraft;
    if (draft && !draft.attempt && !filteredSavedInvoices().some(row => row.id === draft.id)) discardInvoiceVoid();
    rerender();
  });
  el.querySelector("[data-invoice-search]")?.addEventListener("input", event => {
    if (!financeScopeCurrent(scope) || financeUi.denied) return;
    financeUi.invoiceSearch = event.target.value;
    financeUi.invoicePage = 0;
    const draft = financeUi.invoiceVoidDraft;
    if (draft && !draft.attempt && !filteredSavedInvoices().some(row => row.id === draft.id)) discardInvoiceVoid();
    const cursor = event.target.selectionStart;
    rerender();
    const search = document.querySelector("[data-invoice-search]");
    search?.focus({ preventScroll: true });
    if (Number.isInteger(cursor)) search?.setSelectionRange(cursor, cursor);
  });
  if (invoiceDraft && canCreateInvoice(scope)) el.querySelector("[data-invoice-composer-slot]")?.replaceChildren(invoiceDraft.mount);
  if (invoiceProjectEditor && canCreateInvoice(scope)) {
    el.querySelector("[data-invoice-project-link-slot]")?.replaceChildren(invoiceProjectEditor.mount);
  }
  if (openedJobExpense) {
    focusExpense("[data-finance-expense-form] input[name=description]");
    void loadExpenseProjects(openedJobExpense);
  }
  void loadSavedInvoices(rerender);
  if (projectExpenseDraft || reviewDocumentInvoice) void loadAuthoritativeFinance(ws, rerender, { deferLegacy: true });
  else if (!expenseReview) void loadAuthoritativeFinance(ws, rerender);
  void loadCollectionLedger(ws, rerender);
}

function leaveCustomerInvoiceImport() {
  invoiceImportReading = null;
  if (invoiceDraft?.originalImport) closeInvoiceDraft(invoiceDraft);
}

for (const event of ["pf:business-switch-start", "pf:session-change", "hashchange", "pagehide"]) {
  globalThis.window?.addEventListener?.(event, leaveCustomerInvoiceImport);
}

let accountingTab = "overview";
let activeChicagoShotsQuotes = null;
const openedQuoteIntents = new WeakSet();

function openQuotePanelIntent(quotes, { projectQuoteDraft, awaitingQuoteReview } = {}) {
  const intent = projectQuoteDraft || awaitingQuoteReview;
  if (!intent || openedQuoteIntents.has(intent)) return;
  const opened = projectQuoteDraft ? quotes.view.openProjectDraft(intent) : quotes.view.openAwaiting(intent);
  if (opened) openedQuoteIntents.add(intent);
}

function closeChicagoShotsQuotes() {
  const quotes = activeChicagoShotsQuotes;
  if (!quotes) return;
  activeChicagoShotsQuotes = null;
  quotes.observer?.disconnect();
  quotes.controller.abort();
  quotes.view?.destroy?.();
  quotes.root.remove();
}

for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) {
  globalThis.window?.addEventListener?.(event, closeChicagoShotsQuotes);
}

function renderChicagoShotsQuotePanel(body, owner, rerender, options) {
  const authority = financeScopeKey();
  if (!canManageActiveOrg()) {
    closeChicagoShotsQuotes();
    body.textContent = "ChicagoShots owner or admin access is required to view quotes.";
    return;
  }
  const previous = activeChicagoShotsQuotes;
  if (previous?.owner === owner && previous.authority === authority) {
    body.append(previous.root);
    openQuotePanelIntent(previous, options);
    return;
  }

  closeChicagoShotsQuotes();
  const root = body.ownerDocument.createElement("div");
  body.append(root);
  const quotes = { owner, authority, root, controller: new AbortController(), view: null, observer: null };
  activeChicagoShotsQuotes = quotes;
  const isCurrent = () => activeChicagoShotsQuotes === quotes && root.isConnected && accountingTab === "offers" &&
    financeScopeKey() === authority && canManageActiveOrg();
  const client = createChicagoShotsQuoteClient({
    isCurrent, signal: quotes.controller.signal,
    onAccessDenied() {
      closeChicagoShotsQuotes();
      body.textContent = "ChicagoShots owner or admin access is required to view quotes.";
    },
  });
  async function openQuoteInvoice(invoice) {
    if (!isCurrent() || !selectSavedInvoiceStatus("all", { refresh: true })) return false;
    await loadSavedInvoices(rerender);
    if (!isCurrent() || financeUi.invoiceState !== "ready" || !financeUi.invoices?.some(row =>
      row.id === invoice.id && row.number === invoice.number)) return false;

    selectAccountingTab("overview");
    await rerender();
    const current = () => owner.isConnected && accountingTab === "overview" &&
      financeScopeCurrent(authority) && canManageActiveOrg();
    const host = owner.querySelector("[data-accounting-tab-body]");
    return openSavedInvoiceRecord(invoice.id, { host, rerender, isCurrent: current }) === "opened";
  }
  quotes.view = mountChicagoShotsQuotes(root, { isCurrent, openQuoteInvoice, ...client });
  openQuotePanelIntent(quotes, options);
  quotes.observer = new MutationObserver(() => {
    if (activeChicagoShotsQuotes === quotes && !isCurrent()) closeChicagoShotsQuotes();
  });
  quotes.observer.observe(root.ownerDocument.body, { childList: true, subtree: true });
}

export function selectAccountingTab(tab = "overview") {
  accountingTab = ["overview", "offers", "review"].includes(tab) ? tab : "overview";
  if (accountingTab !== "offers") closeChicagoShotsQuotes();
  if (accountingTab !== "overview") {
    leaveCustomerInvoiceImport();
    closeAccountingExport();
    closeInvoiceProjectLink();
    interruptInvoiceOriginal();
    interruptInvoiceVoid();
    leaveFinanceExpenseRoute();
    leaveFinanceExpenseLinkRoute();
  }
}

function renderAccounting(el, rerender, options) {
  const focused = el.ownerDocument.activeElement;
  const focusedTransaction = el.contains(focused) ? focused.dataset.financeTransaction : "";
  const focusedExpenseNotice = el.contains(focused) && focused.matches("[data-finance-expense-review-notice]");
  const focusedInvoiceFilter = el.contains(focused) &&
    ["[data-invoice-status]", "[data-invoice-age]"].find(selector => focused.matches(selector));
  const focusedInvoiceId = el.contains(focused) && focused.matches("[data-saved-invoice] > summary")
    ? focused.parentElement.dataset.savedInvoice : "";
  el.innerHTML = `
    <section class="accounting-hub">
      <nav class="accounting-tabs" aria-label="Accounting sections">
        <button type="button" data-accounting-tab="overview" aria-pressed="${accountingTab === "overview"}" class="${accountingTab === "overview" ? "is-active" : ""}">Cash flow</button>
        <button type="button" data-accounting-tab="offers" aria-pressed="${accountingTab === "offers"}" class="${accountingTab === "offers" ? "is-active" : ""}">Quotes</button>
        <button type="button" data-accounting-tab="review" aria-pressed="${accountingTab === "review"}" class="${accountingTab === "review" ? "is-active" : ""}">Review</button>
      </nav>
      <div class="accounting-tab-body" data-accounting-tab-body></div>
    </section>`;
  const body = el.querySelector("[data-accounting-tab-body]");
  if (accountingTab === "offers" && currentTenantId() === "client-chicagoshots") {
    renderChicagoShotsQuotePanel(body, el, rerender, options);
  } else {
    closeChicagoShotsQuotes();
    if (accountingTab === "offers") renderProposals(body, rerender);
    else if (accountingTab === "review") renderReviews(body, rerender);
    else renderMoney(body, rerender, options);
  }
  if (focusedTransaction) focusSavedTransaction(body, focusedTransaction);
  if (focusedExpenseNotice) body.querySelector("[data-finance-expense-review-notice]")?.focus({ preventScroll: true });
  if (focusedInvoiceFilter) {
    const filter = body.querySelector(focusedInvoiceFilter + ":not(:disabled)") || body.querySelector("[data-invoice-status]");
    filter?.focus({ preventScroll: true });
  }
  if (focusedInvoiceId) {
    const details = [...body.querySelectorAll("[data-saved-invoice]")].find(row => row.dataset.savedInvoice === focusedInvoiceId);
    details?.querySelector("summary")?.focus({ preventScroll: true });
  }
  el.querySelectorAll("[data-accounting-tab]").forEach((button) => button.addEventListener("click", () => {
    selectAccountingTab(button.dataset.accountingTab);
    rerender();
  }));
}

/* ============================= MEMORY ============================= */
function categoryLabel(category) {
  return MEMORY_CATEGORY_LABELS[category] || title(category).replace(/-/g, " ");
}

function memorySourceLabel(source = "") {
  return ({
    "saved-conversation": "saved chat",
    "history-promoted": "promoted history",
    "temporary-chat": "temporary chat",
  })[source] || String(source || "manual").replace(/-/g, " ");
}

function renderMemory(el, rerender) {
  const all = visible(store.state.memory || []);
  const historyAll = visible(store.state.chatHistory || []);
  const stats = memoryStats(all);
  const historyStats = chatHistoryStats(historyAll);
  const query = memoryUi.query.trim().toLowerCase();
  const counts = all.reduce((acc, item) => {
    acc[item.category] = (acc[item.category] || 0) + 1;
    return acc;
  }, {});
  const historyCounts = historyAll.reduce((acc, item) => {
    acc[item.category] = (acc[item.category] || 0) + 1;
    return acc;
  }, {});
  const categories = Object.keys(MEMORY_CATEGORY_LABELS).filter((category) => counts[category] || historyCounts[category]);
  const filtered = all.filter((item) => {
    const inCategory = memoryUi.category === "all" || item.category === memoryUi.category;
    const haystack = `${item.title} ${item.summary} ${item.text} ${(item.tags || []).join(" ")}`.toLowerCase();
    return inCategory && (!query || haystack.includes(query));
  });
  const filteredHistory = historyAll.filter((item) => {
    const inCategory = memoryUi.category === "all" || item.category === memoryUi.category;
    const haystack = `${item.title} ${item.summary} ${item.prompt} ${item.reply} ${item.mode} ${item.route}`.toLowerCase();
    return inCategory && (!query || haystack.includes(query));
  }).slice(0, 20);
  const remembered = all.filter((item) => item.pinnedByUser || item.pinnedByAi).slice(0, 5);
  const expiring = all.filter((item) => {
    if (item.pinnedByUser || item.pinnedByAi) return false;
    const ageDays = Math.floor((Date.now() - new Date(item.createdAt).getTime()) / MEMORY_DAY);
    return MEMORY_RETENTION_DAYS - ageDays <= 5;
  }).slice(0, 4);
  el.innerHTML = `
    <div class="memory-shell">
      <section class="memory-hero">
        <div>
          <p class="overlay-kicker">LOCAL MEMORY</p>
          <h3>Saved memory stays valuable. Chat history shreds itself.</h3>
          <p>Durable memory is for facts, preferences, rules, and business context useful later. Temporary chat history is separate and shredded after ${CHAT_HISTORY_RETENTION_DAYS} days. Trivial chatter is never saved.</p>
        </div>
        <div class="memory-score">
          <b>${stats.total}</b>
          <span>saved memories</span>
        </div>
      </section>
      <div class="stat-row memory-stats">
        <div class="stat"><span>Saved memory</span><b>${stats.total}</b><i>long-term context</i></div>
        <div class="stat"><span>Remembered</span><b>${stats.remembered}</b><i>kept past ${MEMORY_RETENTION_DAYS} days</i></div>
        <div class="stat"><span>Temporary history</span><b>${historyStats.total}</b><i>${CHAT_HISTORY_RETENTION_DAYS}d shred</i></div>
        <div class="stat"><span>Shredding soon</span><b>${historyStats.expiresSoon}</b><i>history cleanup</i></div>
      </div>
      <div class="memory-controls">
        <label class="memory-search">
          <span>Search memory</span>
          <input type="search" data-memory-search value="${esc(memoryUi.query)}" placeholder="Search saved memories and temporary history..." />
        </label>
      </div>
      <form class="memory-add" data-memory-add>
        <textarea rows="3" data-memory-note placeholder="Add a note Phantom should remember for this workspace..."></textarea>
        <button class="btn btn-primary" type="submit">Save memory</button>
      </form>
      <div class="memory-cats" role="list" aria-label="Memory categories">
        <button class="memory-cat ${memoryUi.category === "all" ? "is-active" : ""}" data-memory-cat="all">All <b>${all.length}</b></button>
        ${categories.map((category) => `
          <button class="memory-cat ${memoryUi.category === category ? "is-active" : ""}" data-memory-cat="${esc(category)}">
            ${esc(categoryLabel(category))} <b>${counts[category]}</b>
          </button>`).join("")}
      </div>
      <div class="memory-layout">
        <section>
          <h3 class="ws-subhead">${memoryUi.category === "all" ? "Saved memory" : categoryLabel(memoryUi.category)}</h3>
          <div class="stack">
            ${filtered.map((item) => `
              <article class="record memory-record ${(item.pinnedByUser || item.pinnedByAi) ? "is-remembered" : ""}">
                <button class="record-x" data-act="remove-memory" data-id="${item.id}" aria-label="Remove memory">×</button>
                <div class="record-top">
                  ${wsTag(item.ws)}
                  <h4>${esc(item.title)}</h4>
                  <span class="memory-retention">${esc(memoryRetention(item))}</span>
                </div>
                <p class="record-sub">${esc(categoryLabel(item.category))} · ${esc(memorySourceLabel(item.source))} · ${ago(item.createdAt)}</p>
                <p class="record-notes">${esc(item.summary)}</p>
                <div class="memory-tags">${(item.tags || []).map((tag) => `<span>${esc(tag)}</span>`).join("")}</div>
                <div class="record-actions">
                  <button class="btn ${item.pinnedByUser ? "btn-good" : ""}" data-act="pin-memory" data-id="${item.id}">${item.pinnedByUser ? "Unremember" : "Remember"}</button>
                  <button class="btn btn-quiet" data-act="forget-memory" data-id="${item.id}">Delete</button>
                </div>
              </article>`).join("") || empty(query ? "No saved memories matched that search." : "No saved memories yet. Add a note or let Phantom promote durable context automatically.")}
          </div>
          <h3 class="ws-subhead">Temporary history</h3>
          <p class="ws-note">Short-term chat context stays out of saved memory and shreds after ${CHAT_HISTORY_RETENTION_DAYS} days unless you explicitly save it.</p>
          <div class="stack">
            ${filteredHistory.map((item) => `
              <article class="record memory-record memory-record-history">
                <button class="record-x" data-act="forget-history" data-id="${item.id}" aria-label="Shred history">×</button>
                <div class="record-top">
                  ${wsTag(item.ws)}
                  <h4>${esc(item.title)}</h4>
                  <span class="memory-retention">${esc(chatHistoryRetention(item))}</span>
                </div>
                <p class="record-sub">${esc(categoryLabel(item.category))} · ${esc(item.mode)}${item.route ? ` · ${esc(item.route)}` : ""} · ${ago(item.createdAt)}</p>
                <p class="record-notes">${esc(item.summary)}</p>
                <div class="record-actions">
                  <button class="btn btn-good" data-act="save-history-memory" data-id="${item.id}">Save as memory</button>
                  <button class="btn btn-quiet" data-act="forget-history" data-id="${item.id}">Shred now</button>
                </div>
              </article>`).join("") || empty(query ? "No temporary history matched that search." : "No temporary history retained. Hellos, acks, and throwaway messages are shredded immediately.")}
          </div>
        </section>
        <aside class="memory-side">
          <article class="record">
            <h4>Research packages</h4>
            <p class="record-notes">Saved memory is grouped by topic. Temporary history is visible below but kept out of long-term context unless promoted.</p>
            <div class="memory-package-grid">
              ${Object.entries(MEMORY_CATEGORY_LABELS).map(([category, label]) => `
                <button class="memory-package" data-memory-cat="${esc(category)}">
                  <span>${esc(label)}</span><b>${counts[category] || 0}</b>
                </button>`).join("")}
            </div>
          </article>
          <article class="record">
            <h4>Remembered</h4>
            ${remembered.map((item) => `<p class="record-next">▸ ${esc(item.title)}</p>`).join("") || `<p class="record-notes">Nothing pinned yet. Phantom will pin durable business rules automatically, and you can pin any memory yourself.</p>`}
          </article>
          <article class="record">
            <h4>Cleanup watch</h4>
            ${expiring.map((item) => `<p class="record-next">▸ ${esc(item.title)} <i>${esc(memoryRetention(item))}</i></p>`).join("") || `<p class="record-notes">Saved memory is stable. Temporary history shreds separately after ${CHAT_HISTORY_RETENTION_DAYS} days.</p>`}
          </article>
        </aside>
      </div>
      ${isOwnerOperator() ? `
      <details class="memory-brain-panel" data-memory-brain-panel ${memoryUi.brainOpen ? "open" : ""}>
        <summary>
          <b>Phantom Brain — server memory vault</b>
          <span>What the live brain actually knows and injects into chat: editable memories, operator profile, and a context preview. Owner-only.</span>
        </summary>
        <div class="memory-brain-mount" data-memory-brain-mount>
          <p class="ws-note">Loading the brain panel…</p>
        </div>
      </details>` : ""}
    </div>`;

  const search = el.querySelector("[data-memory-search]");
  if (search) search.addEventListener("input", () => {
    memoryUi.query = search.value;
    renderMemory(el, rerender);
    const next = el.querySelector("[data-memory-search]");
    if (next) {
      next.focus();
      next.setSelectionRange(next.value.length, next.value.length);
    }
  });
  el.querySelectorAll("[data-memory-cat]").forEach((btn) => btn.addEventListener("click", () => {
    memoryUi.category = btn.dataset.memoryCat || "all";
    renderMemory(el, rerender);
  }));
  el.querySelector("[data-memory-add]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const note = el.querySelector("[data-memory-note]")?.value || "";
    if (!note.trim()) return;
    addMemory({ source: "manual", text: note, summary: note, pinnedByUser: true });
    pushActivity("Memory", "saved a private workspace memory.", currentWs());
    rerender();
  });
  /* Phantom Brain (server vault): brain.js is a complete UI over the real
     /phantom-ai/brain/* endpoints — the editable memory that composeBrainContext
     injects into every live chat reply. Mounted lazily on expand so the page
     stays instant, and dynamic-imported because brain.js imports esc from
     this module (a static import would be a cycle). */
  const brainPanel = el.querySelector("[data-memory-brain-panel]");
  if (brainPanel) {
    brainPanel.addEventListener("toggle", () => {
      memoryUi.brainOpen = brainPanel.open;
      if (!brainPanel.open || brainPanel.dataset.mounted) return;
      brainPanel.dataset.mounted = "1";
      const mount = brainPanel.querySelector("[data-memory-brain-mount]");
      import("./brain.js?v=phantom-live-20261221-418")
        .then((mod) => { if (mount && mount.isConnected) mod.renderPhantomBrain(mount); })
        .catch(() => { if (mount) mount.innerHTML = `<p class="ws-note">The brain panel could not load. Check that the backend on the admin PC is running, then reopen this section.</p>`; });
    });
    if (brainPanel.open && !brainPanel.dataset.mounted) {
      brainPanel.dispatchEvent(new Event("toggle"));
    }
  }
  bindActions(el, {
    "pin-memory": (id) => { toggleMemoryRemember(id); rerender(); },
    "forget-memory": (id) => {
      if (confirm("Delete this local memory?")) { forgetMemory(id); rerender(); }
    },
    "remove-memory": (id) => { forgetMemory(id); rerender(); },
    "save-history-memory": (id) => {
      const item = (store.state.chatHistory || []).find((entry) => entry.id === id);
      if (!item) return;
      const text = item.reply ? `User: ${item.prompt}\nPhantom: ${item.reply}` : `User: ${item.prompt}`;
      addMemory({
        source: "history-promoted",
        category: item.category,
        title: item.prompt,
        summary: item.summary || item.reply || item.prompt,
        text,
        tags: [item.mode, item.route, item.category].filter(Boolean),
        pinnedByUser: true,
        createdAt: item.createdAt,
      });
      forgetChatHistory(id);
      pushActivity("Memory", "promoted temporary history into saved memory.", currentWs());
      rerender();
    },
    "forget-history": (id) => { forgetChatHistory(id); rerender(); },
  });
}

/* ============================= TOOL SPINE ============================= */
function renderToolSpineCards({ compact = false } = {}) {
  const tools = store.state.toolSpine || [];
  return `
    <div class="${compact ? "tool-spine-compact" : "tool-spine-grid"}">
      ${tools.map((tool) => `
        <article class="record tool-card tool-mode-${esc(tool.mode)}">
          <div class="record-top">
            <h4><span class="agent-dot"></span>${esc(tool.name)}</h4>
            <span class="chip chip-${esc(tool.status)}">${esc(statusLabel(tool.status))}</span>
          </div>
          <p class="record-sub">${esc(tool.worker)}</p>
          <p class="record-next"><b>What it does:</b> ${esc(tool.role)}</p>
          <p class="record-notes"><b>Owner control:</b> ${esc(tool.ownerControl || "Available from admin Phantom when connected.")}</p>
          <div class="tool-meta">
            <span>${esc(statusLabel(tool.mode))}</span>
            <span>${esc(tool.internal)}</span>
          </div>
        </article>`).join("") || empty("No security scans have been run yet. Connect a scanner or start a real check before Phantom reports posture.")}
    </div>`;
}

/* ============================= WORKFORCE ============================= */
// Capability topology only. These records describe how work can be routed;
// they are not live autonomous workers unless a ledger/activity signal says so.
const WORKFORCE_EMPLOYEES = [
  {
    id: "maya-brooks",
    name: "Maya Brooks",
    title: "Client Success Operator",
    department: "Client Success",
    status: "available",
    focus: "Keeps customer notes clean, catches follow-up gaps, and prepares owner-ready check-ins.",
    skills: ["client care", "handoffs", "retention", "notes"],
    completed: 42,
    productivity: 94,
    workload: 38,
    response: "1.6m",
    lastActivity: "Ready now",
    employeeVisible: true,
  },
  {
    id: "leo-grant",
    name: "Leo Grant",
    title: "Lead Research Specialist",
    department: "Sales",
    status: "working",
    focus: "Researches prospects, enriches lead context, and drafts next-best outreach angles.",
    skills: ["lead research", "prospect notes", "follow-up prep", "pipeline"],
    completed: 57,
    productivity: 91,
    workload: 64,
    response: "2.1m",
    lastActivity: "2m ago",
    employeeVisible: true,
  },
  {
    id: "nina-cross",
    name: "Nina Cross",
    title: "Creator Producer",
    department: "Creator",
    status: "working",
    focus: "Turns ideas into captions, campaign media, generated assets, and approval-ready drafts.",
    skills: ["captions", "media", "campaigns", "creator queue"],
    completed: 36,
    productivity: 89,
    workload: 58,
    response: "2.4m",
    lastActivity: "5m ago",
    employeeVisible: true,
  },
  {
    id: "marcus-vale",
    name: "Marcus Vale",
    title: "Website Technician",
    department: "Websites",
    status: "reviewing",
    focus: "Prepares page changes, checks launch readiness, and flags anything that needs approval.",
    skills: ["site edits", "forms", "launch checks", "copy"],
    completed: 31,
    productivity: 87,
    workload: 52,
    response: "3.0m",
    lastActivity: "8m ago",
    employeeVisible: false,
  },
  {
    id: "ava-monroe",
    name: "Ava Monroe",
    title: "Scheduling Coordinator",
    department: "Operations",
    status: "available",
    focus: "Organizes booking drafts, reminders, and handoff timing without touching calendars directly.",
    skills: ["scheduling", "reminders", "handoffs", "ops"],
    completed: 28,
    productivity: 93,
    workload: 34,
    response: "1.9m",
    lastActivity: "Ready now",
    employeeVisible: true,
  },
  {
    id: "eli-rhodes",
    name: "Eli Rhodes",
    title: "Accounting Assistant",
    department: "Accounting",
    status: "available",
    focus: "Watches transactions, invoice readiness, unpaid items, and cash truth without pretending pipeline is money.",
    skills: ["ledger review", "quotes", "invoice prep", "cashflow"],
    completed: 24,
    productivity: 86,
    workload: 29,
    response: "3.2m",
    lastActivity: "Ready now",
    employeeVisible: false,
  },
  {
    id: "sofia-lane",
    name: "Sofia Lane",
    title: "Creator Ops Manager",
    department: "Creator",
    status: "reviewing",
    focus: "Packages creator drafts, post ideas, and campaign calendars for owner approval.",
    skills: ["creator drafts", "platform fit", "calendar prep", "reviews"],
    completed: 39,
    productivity: 90,
    workload: 47,
    response: "2.7m",
    lastActivity: "11m ago",
    employeeVisible: true,
  },
  {
    id: "theo-knight",
    name: "Theo Knight",
    title: "Security & Access Monitor",
    department: "Security",
    status: "available",
    focus: "Reviews access posture, risky routes, exposed-key warnings, and safety checklists.",
    skills: ["access checks", "risk notes", "route review", "security"],
    completed: 33,
    productivity: 92,
    workload: 41,
    response: "2.5m",
    lastActivity: "Ready now",
    employeeVisible: false,
  },
  {
    id: "iris-cole",
    name: "Iris Cole",
    title: "Proposal Writer",
    department: "Sales",
    status: "available",
    focus: "Drafts quote language, scope notes, and proposal packets that still need owner approval.",
    skills: ["proposal drafts", "offer framing", "scope", "pricing notes"],
    completed: 45,
    productivity: 95,
    workload: 44,
    response: "1.8m",
    lastActivity: "Ready now",
    employeeVisible: true,
  },
  {
    id: "roman-hayes",
    name: "Roman Hayes",
    title: "Operations Supervisor",
    department: "Operations",
    status: "working",
    focus: "Keeps departments coordinated and turns one Phantom request into the right internal route.",
    skills: ["routing", "quality checks", "ops map", "priorities"],
    completed: 61,
    productivity: 96,
    workload: 66,
    response: "1.4m",
    lastActivity: "1m ago",
    employeeVisible: false,
  },
  {
    id: "clara-min",
    name: "Clara Min",
    title: "Workflow Coordinator",
    department: "Operations",
    status: "reviewing",
    focus: "Plans repeatable workflows and safe handoffs, then parks execution behind approval gates.",
    skills: ["workflow drafts", "handoffs", "repeat tasks", "approval gates"],
    completed: 30,
    productivity: 88,
    workload: 46,
    response: "2.9m",
    lastActivity: "13m ago",
    employeeVisible: false,
  },
  {
    id: "owen-price",
    name: "Owen Price",
    title: "Media Systems Operator",
    department: "Creator",
    status: "available",
    focus: "Prepares image and video generation plans, credit estimates, and asset-library organization.",
    skills: ["media lab", "credit checks", "asset library", "render prep"],
    completed: 27,
    productivity: 84,
    workload: 32,
    response: "3.5m",
    lastActivity: "Ready now",
    employeeVisible: true,
  },
];

const WORKFORCE_FILTERS = ["All", "Operations", "Sales", "Creator", "Websites", "Accounting", "Security", "Client Success"];

const SWARM_SUBAGENT_TEMPLATES = [
  {
    id: "signal",
    name: "Signal",
    title: "Signal Scout",
    focus: "Watches incoming context for useful signals, gaps, and next-best routes.",
    skills: ["signal scan", "intake notes", "priority hints", "handoff prep"],
    status: "available",
    completedBoost: 9,
    workloadOffset: -18,
    productivityOffset: 1,
  },
  {
    id: "draft",
    name: "Draft",
    title: "Draft Builder",
    focus: "Turns the lead worker's lane into first-pass copy, plans, checklists, or packets.",
    skills: ["drafting", "structure", "packet prep", "copy pass"],
    status: "working",
    completedBoost: 13,
    workloadOffset: 8,
    productivityOffset: -1,
  },
  {
    id: "qa",
    name: "QA",
    title: "Quality Guard",
    focus: "Checks work for missing details, confusing language, and approval-sensitive risks.",
    skills: ["quality check", "risk notes", "owner review", "polish"],
    status: "reviewing",
    completedBoost: 7,
    workloadOffset: -6,
    productivityOffset: 2,
  },
  {
    id: "relay",
    name: "Relay",
    title: "Route Relay",
    focus: "Hands work to the next desk and keeps the owner approval path clear.",
    skills: ["routing", "handoffs", "queue sync", "approval path"],
    status: "available",
    completedBoost: 6,
    workloadOffset: -12,
    productivityOffset: 0,
  },
  {
    id: "ledger",
    name: "Ledger",
    title: "Receipt Keeper",
    focus: "Tracks what was prepared, why it matters, and what still needs human approval.",
    skills: ["receipts", "memory", "audit trail", "summary"],
    status: "available",
    completedBoost: 5,
    workloadOffset: -22,
    productivityOffset: 1,
  },
  {
    id: "research",
    name: "Research",
    title: "Context Scout",
    focus: "Pulls safe local context, docs, and ledger clues before the lane starts drafting.",
    skills: ["local context", "docs", "receipts", "research notes"],
    status: "available",
    completedBoost: 8,
    workloadOffset: -16,
    productivityOffset: 2,
  },
  {
    id: "plan",
    name: "Plan",
    title: "Sequence Planner",
    focus: "Breaks the work into approval-safe steps and picks the cleanest handoff path.",
    skills: ["planning", "steps", "route design", "risk order"],
    status: "available",
    completedBoost: 10,
    workloadOffset: -10,
    productivityOffset: 1,
  },
  {
    id: "proof",
    name: "Proof",
    title: "Proof Collector",
    focus: "Captures receipts, evidence, and the reason a route was chosen.",
    skills: ["proof log", "evidence", "receipts", "decision trail"],
    status: "available",
    completedBoost: 6,
    workloadOffset: -18,
    productivityOffset: 2,
  },
  {
    id: "feedback",
    name: "Feedback",
    title: "Learning Relay",
    focus: "Turns corrections and outcomes into future routing hints without external action.",
    skills: ["feedback", "corrections", "routing hints", "memory suggestions"],
    status: "available",
    completedBoost: 7,
    workloadOffset: -20,
    productivityOffset: 1,
  },
];

const NEURAL_CELL_TEMPLATES = [
  {
    id: "intake",
    name: "Intake Cell",
    title: "Input Classifier",
    layer: "input",
    focus: "Reads the ask, spots the business lane, and tags missing context.",
    skills: ["intent", "context tags", "missing info", "triage"],
    workloadOffset: -24,
    productivityOffset: 1,
  },
  {
    id: "memory",
    name: "Memory Cell",
    title: "Context Recall",
    layer: "memory",
    focus: "Pulls useful local memory and keeps private context attached to the route.",
    skills: ["memory", "context", "receipts", "workspace history"],
    workloadOffset: -20,
    productivityOffset: 2,
  },
  {
    id: "rank",
    name: "Rank Cell",
    title: "Priority Scorer",
    layer: "reasoning",
    focus: "Scores urgency, value, risk, and the next useful move.",
    skills: ["priority", "value score", "risk score", "next action"],
    workloadOffset: -10,
    productivityOffset: 1,
  },
  {
    id: "compose",
    name: "Compose Cell",
    title: "Draft Neuron",
    layer: "draft",
    focus: "Builds the first useful output chunk before QA sees it.",
    skills: ["draft", "structure", "copy", "artifact prep"],
    workloadOffset: 6,
    productivityOffset: -1,
  },
  {
    id: "verify",
    name: "Verify Cell",
    title: "Truth Check",
    layer: "review",
    focus: "Checks claims, labels assumptions, and catches mismatch before review.",
    skills: ["verification", "assumptions", "consistency", "review"],
    workloadOffset: -8,
    productivityOffset: 2,
  },
  {
    id: "guard",
    name: "Guard Cell",
    title: "Safety Gate",
    layer: "safety",
    focus: "Keeps sends, posts, uploads, payments, deploys, and access changes gated.",
    skills: ["guardrails", "approval", "risk", "external action block"],
    workloadOffset: -14,
    productivityOffset: 1,
  },
  {
    id: "route",
    name: "Route Cell",
    title: "Handoff Router",
    layer: "routing",
    focus: "Connects the output to the right workspace, worker, or approval packet.",
    skills: ["handoff", "workspace route", "queue", "owner review"],
    workloadOffset: -18,
    productivityOffset: 0,
  },
  {
    id: "archive",
    name: "Archive Cell",
    title: "Receipt Writer",
    layer: "ledger",
    focus: "Packages a clean receipt so Phantom remembers the useful parts.",
    skills: ["receipt", "summary", "local memory", "audit trail"],
    workloadOffset: -22,
    productivityOffset: 1,
  },
  {
    id: "feedback",
    name: "Feedback Cell",
    title: "Correction Learner",
    layer: "learning",
    focus: "Turns corrections, approvals, and rejects into lower-risk future routing hints.",
    skills: ["feedback", "correction", "profile hint", "owner preference"],
    workloadOffset: -16,
    productivityOffset: 2,
  },
  {
    id: "health",
    name: "Health Cell",
    title: "Tool Health Check",
    layer: "health",
    focus: "Checks connected tools and blocked/manual modes before work routes.",
    skills: ["health", "tool state", "manual mode", "blocked routes"],
    workloadOffset: -18,
    productivityOffset: 1,
  },
];

function workerInitials(name = "") {
  return String(name).split(/\s+/).map((part) => part[0]).filter(Boolean).slice(0, 2).join("").toUpperCase() || "PF";
}

function clampWorkerMetric(value, min = 0, max = 100) {
  return Math.max(min, Math.min(max, Math.round(Number(value) || 0)));
}

function buildEmployeeSubagents(employee) {
  const first = String(employee.name || "Phantom").split(/\s+/)[0] || "Phantom";
  return SWARM_SUBAGENT_TEMPLATES.map((template, index) => ({
    id: `${employee.id}-${template.id}`,
    name: `${first} ${template.name}`,
    title: template.title,
    department: employee.department,
    status: "mapped",
    focus: `${template.focus} Lead worker: ${employee.name}.`,
    skills: template.skills,
    completed: 0,
    productivity: null,
    workload: 0,
    response: "mapped",
    lastActivity: "Topology only",
    employeeVisible: employee.employeeVisible !== false && index < 3,
    parentId: employee.id,
    parentName: employee.name,
    workerType: "subagent",
  }));
}

function buildSubagentCells(employee, subagent) {
  return NEURAL_CELL_TEMPLATES.map((template, index) => ({
    id: `${subagent.id}-${template.id}`,
    name: `${subagent.name} ${template.name}`,
    title: template.title,
    department: employee.department,
    status: "mapped_cell",
    focus: `${template.focus} Parent subagent: ${subagent.name}. Root worker: ${employee.name}.`,
    skills: template.skills,
    completed: 0,
    productivity: null,
    workload: 0,
    response: "contract",
    lastActivity: "Mapped processing contract",
    employeeVisible: false,
    parentId: subagent.id,
    parentName: subagent.name,
    rootParentId: employee.id,
    rootParentName: employee.name,
    workerType: "cell",
    neuralLayer: template.layer,
  }));
}

function workerStatusLabel(status) {
  return ({
    available: "Available",
    working: "Working",
    reviewing: "Reviewing",
    observed: "Ledger signal",
    defined: "Defined",
    mapped: "Mapped",
    mapped_cell: "Mapped cell",
    blocked_by_parent: "Blocked by parent",
    "waiting-approval": "Waiting approval",
    offline: "Offline",
  })[status] || title(status);
}

export function buildWorkerRoster() {
  const activity = store.state.activity || [];
  const pendingApprovals = visible(store.state.approvals).filter((a) => a.status === "pending").length;
  const employees = WORKFORCE_EMPLOYEES.map((employee) => ({ ...employee, workerType: "employee" }));
  const network = employees.flatMap((employee) => {
    const subagents = buildEmployeeSubagents(employee);
    const cells = subagents.flatMap((subagent) => buildSubagentCells(employee, subagent));
    return [employee, ...subagents, ...cells];
  });
  return network.map((employee) => {
    const recent = activity.find((entry) =>
      String(entry.who || "").toLowerCase().includes(employee.name.toLowerCase())
      || String(entry.text || "").toLowerCase().includes(employee.department.toLowerCase()));
    const approvalRoot = employee.rootParentId || employee.parentId || employee.id;
    const waitingOnApproval = pendingApprovals > 0 && ["iris-cole", "sofia-lane", "marcus-vale"].includes(approvalRoot);
    const workerType = employee.workerType || "employee";
    const truthStatus = waitingOnApproval
      ? "waiting-approval"
      : recent
        ? "observed"
        : workerType === "cell"
          ? "mapped_cell"
          : workerType === "subagent"
            ? "mapped"
            : "defined";
    return {
      ...employee,
      worker_id: employee.id,
      display_name: employee.name,
      role: employee.title,
      current_task: employee.focus,
      capabilities: employee.skills,
      status: truthStatus,
      avatar: { initials: workerInitials(employee.name), tone: truthStatus },
      last_active_at: recent ? ago(recent.at) : "No ledger activity",
      has_activity: !!recent,
      completed: recent ? 1 : 0,
      productivity: null,
      workload: 0,
      response: "not live-measured",
      metric_source: recent ? "local activity ledger" : "workforce map only",
      approvals_required: waitingOnApproval ? pendingApprovals : 0,
      client_visible: employee.employeeVisible !== false,
      worker_type: workerType,
      parent_id: employee.parentId || null,
      parent_name: employee.parentName || null,
      root_parent_id: employee.rootParentId || null,
      root_parent_name: employee.rootParentName || null,
      neural_layer: employee.neuralLayer || null,
    };
  });
}

function workerMatchesFilter(worker) {
  if (workerUi.filter === "all") return true;
  if (workerUi.filter === "employees") return worker.worker_type === "employee";
  if (workerUi.filter === "subagents") return worker.worker_type === "subagent";
  if (workerUi.filter === "cells") return worker.worker_type === "cell";
  if (workerUi.filter === "approval") return worker.status === "waiting-approval";
  return worker.department.toLowerCase().replace(/\s+/g, "-") === workerUi.filter;
}

function workerSortScore(worker) {
  return ({ "waiting-approval": 0, observed: 1, defined: 2, mapped: 3, mapped_cell: 4, offline: 5 })[worker.status] || 6;
}

function workerPreviewTitle(kind, workerName) {
  if (kind === "safety") return `Approval rules - ${workerName}`;
  return `Work route - ${workerName}`;
}

function workerPreviewSteps(worker, kind) {
  if (kind === "safety") return [
    `${worker.display_name} can prepare, draft, research, organize, and recommend.`,
    "External moves like email, posting, uploads, deploys, payments, or client-visible changes still return to approval.",
    "Phantom shows the owner what changed before anything leaves the workspace.",
  ];
  return [
    "You tell Phantom AI the outcome you want.",
    `Phantom routes the right part of the work to ${worker.display_name} in ${worker.department}.`,
    "The employee prepares the work and brings important decisions back to the owner.",
  ];
}

function renderWorkerPreview(worker, kind = "delegate") {
  const name = worker?.display_name || "worker";
  return `
    <section class="worker-preview-panel">
      <div>
        <p class="worker-kicker">Preview only</p>
        <h4>${esc(workerPreviewTitle(kind, name))}</h4>
      </div>
      <ol>
        ${workerPreviewSteps(worker, kind).map((step) => `<li>${esc(step)}</li>`).join("")}
      </ol>
      <p class="worker-preview-safe">Visibility only - nothing was sent, posted, uploaded, charged, deployed, or exposed.</p>
      <div class="worker-actions">
        <button class="btn" data-act="worker-preview-close">Close</button>
        <button class="btn btn-quiet" disabled title="Approval-gated by design">Approval first</button>
      </div>
    </section>`;
}

function workerMeshTone(worker) {
  if (worker.status === "waiting-approval") return "approval";
  if (worker.status === "offline") return "blocked";
  if (worker.status === "observed" || worker.has_activity) return "live";
  if (worker.status === "mapped_cell") return "idle";
  if (worker.status === "mapped" || worker.status === "defined") return "ready";
  return "ready";
}

function workerMeshGroup(worker) {
  const dept = String(worker.department || "").toLowerCase();
  if (/content|creator/.test(dept)) return "media";
  if (/websites/.test(dept)) return "build";
  if (/security/.test(dept)) return "protect";
  if (/finance|accounting/.test(dept)) return "memory";
  if (/sales/.test(dept)) return "brain";
  return "ops";
}

function privateAdminRouteReached() {
  return isOwnerOperator() || (isLocalDevHost() && isAdmin());
}

function baselineWorkerCount(runtime) {
  if (!runtime) return LOCAL_CORE_WORKERS.length + (privateAdminRouteReached() ? 1 : 0);
  return Number(runtime?.summary?.enabled_automation_jobs ?? runtime?.summary?.baseline_workers_online ?? 0);
}

// The interactive network stays inside the Workforce page. Smaller screens
// use the compact tap-to-select layout instead of pan/zoom.
function workerWebEnabled() {
  return !window.matchMedia("(max-width: 760px)").matches;
}

// Measures the actual rendered position of every node (post-layout, at the
// world's current zoom=1 baseline) and returns a pan/zoom that centers and
// fills the stage. Works regardless of node count, since it reads real
// bounding boxes rather than assuming the fixed 118/208px radii fill any
// particular stage size.
function computeWorkerWebAutoFit(stageEl, worldEl) {
  const stageRect = stageEl.getBoundingClientRect();
  // .worker-cell-dot (decorative helper-lane dust) deliberately excluded -
  // it extends much further out than the actual interactive nodes, and
  // including it just zooms everything out to make room for decoration.
  const nodes = worldEl.querySelectorAll(".worker-node");
  if (!nodes.length || !stageRect.width || !stageRect.height) {
    return { x: stageRect.width / 2, y: stageRect.height / 2, zoom: 1 };
  }
  // getBoundingClientRect() returns already-transformed screen coordinates.
  // Measuring while a prior pan/zoom is still applied compounds the error on
  // every re-fit after the first one (which happened to run at the identity
  // transform, so it looked correct) - selecting a subagent to reveal its
  // task tier, for example, would compute a wildly wrong pan/zoom because it
  // measured positions already skewed by the previous fit. Reset to identity
  // before measuring so every fit reads the same true, untransformed layout;
  // the caller overwrites this transform with the freshly computed one
  // immediately after, so there's no visible flicker.
  const previousTransform = worldEl.style.transform;
  worldEl.style.transform = "none";
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  nodes.forEach((node) => {
    const r = node.getBoundingClientRect();
    minX = Math.min(minX, r.left); maxX = Math.max(maxX, r.right);
    minY = Math.min(minY, r.top); maxY = Math.max(maxY, r.bottom);
  });
  worldEl.style.transform = previousTransform;
  const contentW = maxX - minX || 1;
  const contentH = maxY - minY || 1;
  const padding = 0.82; // breathing room around the edges
  const zoom = Math.min((stageRect.width * padding) / contentW, (stageRect.height * padding) / contentH, 1.6);
  const contentCenterX = (minX + maxX) / 2 - stageRect.left;
  const contentCenterY = (minY + maxY) / 2 - stageRect.top;
  return {
    x: stageRect.width / 2 - contentCenterX * zoom,
    y: stageRect.height / 2 - contentCenterY * zoom,
    zoom,
  };
}

function applyWorkerWebTransform(worldEl) {
  worldEl.style.transform = `translate(${workerWebUi.pan.x}px, ${workerWebUi.pan.y}px) scale(${workerWebUi.zoom})`;
}

// Called once per real render (after el.innerHTML is set), not per pointer
// event - drag/wheel handlers below mutate workerWebUi and repaint the
// transform directly, skipping the full-page rerender() for smooth 60fps
// interaction.
function wireWorkerWeb(el, rerender) {
  if (!workerWebEnabled()) return;
  const stage = el.querySelector("[data-worker-web-stage]");
  const world = el.querySelector("[data-worker-web-world]");
  if (!stage || !world) return;

  if (workerWebUi._needsFit) {
    workerWebUi._needsFit = false;
    const fit = computeWorkerWebAutoFit(stage, world);
    workerWebUi.pan = { x: fit.x, y: fit.y };
    workerWebUi.zoom = fit.zoom;
  }
  applyWorkerWebTransform(world);

  const MIN_ZOOM = 0.4, MAX_ZOOM = 2.5;
  let dragging = false, dragStartX = 0, dragStartY = 0, panStartX = 0, panStartY = 0, dragMoved = false;

  // Dragging can start anywhere on the canvas, including on top of a node -
  // in a dense web, requiring an empty-pixel starting point turns every pan
  // attempt into "click, drag, click" hunting for a gap. A stationary press
  // still opens that node (dragMoved stays false); a press that moves is a
  // pan, and the capture-phase click listener below swallows the resulting
  // click before the node's own click handler ever sees it.
  let captured = false;
  stage.onpointerdown = (event) => {
    if (event.button !== undefined && event.button !== 0) return;
    if (event.target.closest(".worker-web-controls, .worker-web-search, .worker-mesh-foot")) return;
    dragging = true; dragMoved = false; captured = false;
    dragStartX = event.clientX; dragStartY = event.clientY;
    panStartX = workerWebUi.pan.x; panStartY = workerWebUi.pan.y;
    // Pointer capture is NOT taken here - only once movement proves this is a
    // real drag (below). Capturing immediately on every press would retarget
    // the eventual click event to the stage itself, so a plain tap on a node
    // (zero movement) would never reach that node's own click handler at all.
  };
  stage.onpointermove = (event) => {
    if (!dragging) return;
    const dx = event.clientX - dragStartX, dy = event.clientY - dragStartY;
    if (!dragMoved && (Math.abs(dx) > 4 || Math.abs(dy) > 4)) {
      dragMoved = true;
      stage.setPointerCapture(event.pointerId);
      captured = true;
    }
    if (!dragMoved) return;
    workerWebUi.pan = { x: panStartX + dx, y: panStartY + dy };
    applyWorkerWebTransform(world);
  };
  stage.onpointerup = (event) => {
    dragging = false;
    if (captured) { stage.releasePointerCapture(event.pointerId); captured = false; }
  };
  // Capture phase runs before the node button's own bubble-phase click
  // handler, so stopping it here actually prevents the select - a bubble-
  // phase listener on the stage would run too late (the button's handler
  // already fired by then).
  stage.addEventListener("click", (event) => {
    if (dragMoved) { event.stopPropagation(); event.preventDefault(); dragMoved = false; }
  }, true);
  stage.onwheel = (event) => {
    event.preventDefault();
    const rect = stage.getBoundingClientRect();
    const cursorX = event.clientX - rect.left, cursorY = event.clientY - rect.top;
    const zoomFactor = Math.exp(-event.deltaY * 0.0015);
    const nextZoom = Math.min(Math.max(workerWebUi.zoom * zoomFactor, MIN_ZOOM), MAX_ZOOM);
    const ratio = nextZoom / workerWebUi.zoom;
    // keep the point under the cursor visually fixed while zooming
    workerWebUi.pan = {
      x: cursorX - (cursorX - workerWebUi.pan.x) * ratio,
      y: cursorY - (cursorY - workerWebUi.pan.y) * ratio,
    };
    workerWebUi.zoom = nextZoom;
    applyWorkerWebTransform(world);
  };

  const searchInput = el.querySelector("[data-worker-web-search]");
  if (searchInput) {
    searchInput.oninput = () => {
      workerWebUi.search = searchInput.value;
      const query = workerWebUi.search.trim().toLowerCase();
      world.querySelectorAll(".worker-node").forEach((node) => {
        const label = (node.querySelector(".worker-node-label")?.textContent || "").toLowerCase();
        const isMatch = query.length > 0 && label.includes(query);
        node.classList.toggle("is-web-match", isMatch);
        node.classList.toggle("is-web-dimmed", query.length > 0 && !isMatch);
      });
    };
    searchInput.onkeydown = (event) => {
      if (event.key !== "Enter") return;
      const firstMatch = world.querySelector(".worker-node.is-web-match");
      if (!firstMatch) return;
      const stageRect = stage.getBoundingClientRect();
      const nodeRect = firstMatch.getBoundingClientRect();
      const nodeCenterX = (nodeRect.left + nodeRect.right) / 2 - stageRect.left;
      const nodeCenterY = (nodeRect.top + nodeRect.bottom) / 2 - stageRect.top;
      const worldCenterX = (nodeCenterX - workerWebUi.pan.x) / workerWebUi.zoom;
      const worldCenterY = (nodeCenterY - workerWebUi.pan.y) / workerWebUi.zoom;
      const targetZoom = Math.min(Math.max(1.4, MIN_ZOOM), MAX_ZOOM);
      workerWebUi.zoom = targetZoom;
      workerWebUi.pan = {
        x: stageRect.width / 2 - worldCenterX * targetZoom,
        y: stageRect.height / 2 - worldCenterY * targetZoom,
      };
      applyWorkerWebTransform(world);
    };
  }

  if (workerWebEscapeHandler) document.removeEventListener("keydown", workerWebEscapeHandler);
  workerWebEscapeHandler = (event) => {
    if (event.key === "Escape" && workerUi.view === "map" && workerUi.selectedId) {
      workerUi.selectedId = "";
      rerender();
    }
  };
  document.addEventListener("keydown", workerWebEscapeHandler);
}

function renderWorkerMesh(workers, runtime = null, subagentsByParent = new Map(), cellsBySubagent = new Map()) {
  const employeeNodes = workers.filter((worker) => worker.worker_type === "employee");
  const subagentNodes = workers.filter((worker) => worker.worker_type === "subagent");
  const cellNodes = workers.filter((worker) => worker.worker_type === "cell");
  const mobileWeb = window.matchMedia("(max-width: 560px)").matches;
  const webEnabled = workerWebEnabled();
  // Desktop's fullscreen pan/zoom canvas can hold the real subagent
  // population (~100, not an arbitrary 28) - that was the actual complaint:
  // "1000+ workers, I see 50 circles." Mobile's small in-page box keeps a
  // modest cap since there's no pan/zoom room to escape into there.
  const cappedSubagents = mobileWeb ? subagentNodes.slice(0, 12) : subagentNodes;
  const overflowSubagents = subagentNodes.length - cappedSubagents.length;
  const paintedCells = webEnabled ? [] : cellNodes.slice(0, 360);
  const hiddenCells = cellNodes.length - paintedCells.length;

  const selectedWorker = workers.find((worker) => worker.worker_id === workerUi.selectedId);
  // Subagents only exist in the web when they're relevant: selecting an
  // employee reveals its own subagents; selecting a subagent reveals its
  // siblings (same parent). Nothing selected = just the employee circles.
  // This replaces always drawing the full ~100-subagent population, which
  // was the actual complaint - too much at once to read.
  const visibleParentId = selectedWorker?.worker_type === "employee" ? selectedWorker.worker_id
    : selectedWorker?.worker_type === "subagent" ? (selectedWorker.parent_id || null)
    : null;

  const CORE_RADIUS = visibleParentId ? 160 : 235;
  const MOBILE_CORE_RADIUS = 96;
  const MOBILE_SUBAGENT_RADIUS = 150;
  const SHELL_BASE_RADIUS = 285;
  const slicePerEmployee = 360 / Math.max(1, employeeNodes.length);
  const cappedSubagentIds = new Set(cappedSubagents.map((s) => s.worker_id));

  const subagentSlots = [];
  const visibleEmployeeIndex = visibleParentId ? employeeNodes.findIndex((e) => e.worker_id === visibleParentId) : -1;
  if (visibleEmployeeIndex >= 0) {
    const employeeAngle = visibleEmployeeIndex * slicePerEmployee;
    const kids = (subagentsByParent.get(visibleParentId) || []).filter((s) => cappedSubagentIds.has(s.worker_id));
    kids.forEach((subagent, i) => {
      const angle = employeeAngle + ((i + 0.5) / Math.max(1, kids.length)) * 360;
      subagentSlots.push({ worker: subagent, angle, radius: SHELL_BASE_RADIUS });
    });
  }

  // A selected subagent additionally reveals its own connected tasks (the
  // "cell"/helper-lane tier) - the thing actually asked for: click a worker,
  // then a subagent, and see what it's connected to and whether it's live.
  const cellSlots = [];
  const CELLS_PER_SHELL = 3;
  const CELL_SHELL_BASE = 370;
  const CELL_SHELL_STEP = 58;
  if (selectedWorker?.worker_type === "subagent") {
    const anchor = subagentSlots.find((slot) => slot.worker.worker_id === selectedWorker.worker_id);
    if (anchor) {
      const tasks = cellsBySubagent.get(selectedWorker.worker_id) || [];
      const taskFanSpread = 80;
      tasks.forEach((cell, i) => {
        const shell = Math.floor(i / CELLS_PER_SHELL);
        const shellStart = shell * CELLS_PER_SHELL;
        const slotsInShell = Math.min(CELLS_PER_SHELL, tasks.length - shellStart);
        const slotInShell = i - shellStart;
        const withinShell = slotsInShell > 1 ? (slotInShell / (slotsInShell - 1) - 0.5) : 0;
        const angle = anchor.angle + withinShell * taskFanSpread;
        const radius = CELL_SHELL_BASE + shell * CELL_SHELL_STEP;
        cellSlots.push({ worker: cell, angle, radius });
      });
    }
  }

  const webNode = (worker, angle, radius, mobileRadius, tier, index) => {
    const tone = workerMeshTone(worker);
    const group = workerMeshGroup(worker);
    // "Doing something right now" gets a visible pulse; idle nodes stay
    // still - motion should mean something, not run on every node all the
    // time regardless of whether there's anything actually happening.
    const isLive = tone === "live" || tone === "approval" || worker.has_activity;
    const isTask = tier === "task";
    const style = `--node-angle:${angle}deg; --node-radius:${radius}px; --node-mobile-radius:${mobileRadius}px; --node-delay:${(index % 7) * 0.28}s; --thread-delay:${(index % 9) * 0.4}s`;
    const subLabel = isTask ? workerStatusLabel(worker.status) : (tier !== "core" ? "subagent" : worker.department);
    return `
      <div class="worker-thread worker-thread-${esc(tone)} ${isLive ? "is-live" : ""}" style="${style}" aria-hidden="true"></div>
      <button type="button" class="worker-node worker-node-${esc(tone)} worker-node-${esc(group)} ${tier !== "core" ? "is-subagent" : ""} ${isTask ? "is-task" : ""} ${isLive ? "is-live" : ""} ${workerUi.selectedId === worker.worker_id ? "is-selected" : ""}" style="${style}" data-act="worker-select" data-id="${esc(worker.worker_id)}" aria-pressed="${workerUi.selectedId === worker.worker_id ? "true" : "false"}" aria-label="Open ${esc(worker.display_name)} worker details" title="${esc(worker.display_name)} — ${esc(worker.current_task || worker.role)}">
        <span class="worker-node-orb">${esc(worker.avatar?.initials || workerInitials(worker.display_name))}</span>
        <span class="worker-node-label">${esc(worker.display_name)}</span>
        <i>${esc(subLabel)}</i>
      </button>`;
  };

  const cellDot = (worker, index) => {
    const layer = String(worker.neural_layer || "mapped").toLowerCase().replace(/[^a-z0-9_-]/g, "") || "mapped";
    const group = workerMeshGroup(worker);
    const ring = index % 12;
    const angle = (index * 137.508 + ring * 9) % 360;
    const radius = (mobileWeb ? 184 : 720) + ring * (mobileWeb ? 7 : 32) + ((index % 5) - 2) * (mobileWeb ? 2 : 6);
    const size = mobileWeb ? 2 + (index % 3) : 2.4 + (index % 4) * 0.45;
    const alpha = 0.32 + (index % 5) * 0.07;
    const style = `--cell-angle:${angle}deg; --cell-radius:${radius}px; --cell-size:${size}px; --cell-alpha:${alpha}; --cell-delay:${(index % 17) * 0.18}s`;
    return `<span class="worker-cell-dot worker-cell-${esc(layer)} worker-cell-${esc(group)}" style="${style}" title="${esc(worker.display_name)} — ${esc(worker.role)}"></span>`;
  };

  const coreRingNodes = employeeNodes.map((worker, index) => webNode(worker, index * slicePerEmployee, CORE_RADIUS, MOBILE_CORE_RADIUS, "core", index)).join("");
  const outerRingNodes = subagentSlots.map((slot, index) => webNode(slot.worker, slot.angle, slot.radius, MOBILE_SUBAGENT_RADIUS, "subagent", index)).join("");
  const taskRingNodes = cellSlots.map((slot, index) => webNode(slot.worker, slot.angle, slot.radius, MOBILE_SUBAGENT_RADIUS, "task", index)).join("");
  const helperLaneDots = paintedCells.map((worker, index) => cellDot(worker, index)).join("");

  const observed = workers.filter((worker) => worker.has_activity).length;
  const waiting = workers.filter((worker) => worker.status === "waiting-approval").length;
  const mapped = workers.length;
  const departments = new Set(workers.map((worker) => worker.department)).size;
  const baselineOnline = runtime ? baselineWorkerCount(runtime) : null;
  const recentJobs = runtime?.summary?.tasks_in_window;

  return `
    <section class="worker-mesh" aria-label="Worker operations web">
      <div class="worker-mesh-stage ${webEnabled ? "is-web-active" : ""}" data-worker-web-stage>
        <div class="worker-web-world" data-worker-web-world ${webEnabled ? `style="transform: translate(${workerWebUi.pan.x}px, ${workerWebUi.pan.y}px) scale(${workerWebUi.zoom})"` : ""}>
          <div class="worker-mesh-rings" aria-hidden="true">
            <span></span><span></span><span></span><span></span><span></span>
          </div>
          <div class="worker-cell-field" aria-hidden="true">
            ${helperLaneDots}
          </div>
          <div class="worker-node-field">
            ${coreRingNodes}
            ${outerRingNodes}
            ${taskRingNodes}
          </div>
          <div class="worker-core">
            <span>PF</span>
            <b>Phantom</b>
            <i>master router</i>
          </div>
        </div>
        ${webEnabled ? `
        <div class="worker-web-controls">
          <label class="worker-web-search">
            <input type="search" data-worker-web-search placeholder="Find a worker…" value="${esc(workerWebUi.search)}" aria-label="Search workers" />
          </label>
          <button class="worker-web-fit" type="button" data-act="worker-web-fit" aria-label="Fit the full worker network in view">Fit network</button>
        </div>
        ` : ""}
        <div class="worker-mesh-foot">
          <div class="worker-web-legend" aria-label="Legend">
            <span><i class="worker-legend-dot worker-legend-live"></i>Ledger activity</span>
            <span><i class="worker-legend-dot worker-legend-approval"></i>Waiting on you</span>
            <span><i class="worker-legend-dot worker-legend-ready"></i>Mapped</span>
            <span><i class="worker-legend-dot worker-legend-cell"></i>Helper lane</span>
            <span><i class="worker-legend-dot worker-legend-blocked"></i>Offline</span>
            ${overflowSubagents > 0 ? `<span class="worker-legend-more">+${overflowSubagents} more subagents</span>` : ""}
            ${hiddenCells > 0 ? `<span class="worker-legend-more">+${hiddenCells.toLocaleString()} helper lanes beyond mobile view</span>` : `<span class="worker-legend-more">${cellNodes.length.toLocaleString()} helper lanes rendered</span>`}
          </div>
        </div>
      </div>
    </section>`;
}

function renderBaselineWorkers(runtime) {
  if (workerRuntime.state === "loading" || workerRuntime.state === "idle") {
    return `<section class="worker-baseline"><div><p class="worker-kicker">Always-on crew</p><h4>Checking baseline services…</h4></div></section>`;
  }
  if (!runtime || workerRuntime.state === "error") {
    const services = [
      ...LOCAL_CORE_WORKERS,
      ...(privateAdminRouteReached() ? [{ name: "Owner access", note: "This session has verified platform operator access" }] : []),
    ];
    return `
      <section class="worker-baseline worker-baseline-local">
        <div class="worker-baseline-copy">
          <p class="worker-kicker">Always-on crew</p>
          <h4>${services.length} core workers ready</h4>
          <p>Live job totals need the authenticated worker backend. Core local services are still available.</p>
        </div>
        <div class="worker-baseline-grid">
          ${services.map((service) => `<span class="worker-baseline-service"><i></i><b>${esc(service.name)}</b><small>${esc(service.note)}</small></span>`).join("")}
        </div>
        <button class="btn btn-quiet" data-act="worker-runtime-retry">Re-check live status</button>
      </section>`;
  }

  const workers = Array.isArray(runtime.workers) ? runtime.workers : [];
  const online = workers.filter((worker) => worker.state === "active");
  const recentJobs = Number(runtime.summary?.tasks_in_window || 0);
  const baselineOnline = baselineWorkerCount(runtime);
  const attentionJobs = Number(runtime.summary?.automation_jobs_needing_attention || 0);
  const neverRun = Number(runtime.summary?.automation_jobs_never_run || 0);
  const lastError = Number(runtime.summary?.automation_jobs_last_error || 0);
  const privateHostReached = privateAdminRouteReached();
  const services = [
    ...online.slice(0, 9).map((worker) => ({ name: worker.name, note: worker.role, live: true })),
    ...(privateHostReached && !online.some((worker) => worker.id === "gatekeeper")
      ? [{ name: "Owner access", note: "This session has verified platform operator access", live: true }]
      : []),
  ];

  return `
    <section class="worker-baseline">
      <div class="worker-baseline-copy">
        <p class="worker-kicker">Real worker engine</p>
        <h4>${baselineOnline} scheduled workers · ${attentionJobs} need attention</h4>
        <p>${recentJobs ? `${recentJobs} real job${recentJobs === 1 ? "" : "s"} logged in the last 24 hours.` : "No worker jobs logged in the last 24 hours."} ${attentionJobs ? `${lastError} failed and ${neverRun} have not produced a first receipt yet.` : "No attention blockers reported by the automation engine."}</p>
      </div>
      <div class="worker-baseline-grid">
        ${services.map((service) => `<span class="worker-baseline-service"><i></i><b>${esc(service.name)}</b><small>${esc(service.note)}</small></span>`).join("")}
      </div>
    </section>`;
}

function renderWorkerCard(worker, _unused = [], options = {}) {
  const showActions = options.actions !== false;
  const previewOpen = workerUi.preview?.workerId === worker.worker_id;
  const previewExpanded = (kind) => previewOpen && workerUi.preview?.kind === kind;
  const meshTone = workerMeshTone(worker);
  return `
    <article class="worker-card worker-${esc(worker.status)} ${worker.worker_type === "subagent" ? "is-subagent" : "is-employee"}" role="listitem">
      <div class="worker-card-visual worker-card-visual-${esc(meshTone)}" aria-hidden="true">
        <span></span><span></span><span></span><span></span>
      </div>
      <div class="worker-card-top">
        <span class="wf-avatar wf-avatar-${esc(worker.avatar?.tone || worker.status)}">${esc(worker.avatar?.initials || workerInitials(worker.display_name))}</span>
        <div class="worker-id">
          <b>${esc(worker.display_name)}</b>
          <i>${esc(worker.role)}</i>
        </div>
        <span class="worker-status"><span></span>${esc(workerStatusLabel(worker.status))}</span>
      </div>
      <div class="worker-dept">${esc(worker.worker_type === "subagent" ? `${worker.department} subagent` : worker.department)}</div>
      ${worker.parent_name ? `<p class="worker-parent">Reports to ${esc(worker.parent_name)}</p>` : ""}
      <p class="worker-task">${esc(worker.current_task)}</p>
      <div class="worker-productivity">
        <span><b>${worker.has_activity ? "yes" : "no"}</b> ledger signal</span>
        <span><b>${worker.completed}</b> observed tasks</span>
        <span>${esc(worker.last_active_at)}</span>
      </div>
      <div class="worker-tags">
        ${worker.capabilities.slice(0, 4).map((tag) => `<span>${esc(tag)}</span>`).join("")}
      </div>
      <div class="worker-facts">
        <span>${worker.approvals_required ? "Waiting on approval" : "Approval-safe"}</span>
        <span>${worker.worker_type === "subagent" ? "Subagent" : "Lead worker"}</span>
        <span>No outside action alone</span>
      </div>
      ${showActions ? `
        <div class="worker-actions">
          <button class="btn" data-act="worker-preview" data-id="${esc(worker.worker_id)}" data-preview="route" aria-expanded="${previewExpanded("route") ? "true" : "false"}">View routing</button>
          <button class="btn btn-quiet" data-act="worker-preview" data-id="${esc(worker.worker_id)}" data-preview="safety" aria-expanded="${previewExpanded("safety") ? "true" : "false"}">Approval rules</button>
        </div>` : ""}
      ${previewOpen ? renderWorkerPreview(worker, workerUi.preview.kind) : ""}
    </article>`;
}

function renderWorkforceFlow() {
  const steps = [
    ["Ask Phantom", "You ask for an outcome, not a worker assignment."],
    ["Route Work", "Phantom chooses the right department and employee behind the scenes."],
    ["Prepare Draft", "The employee researches, organizes, writes, checks, or packages the work."],
    ["Approve Action", "Anything external comes back to the owner before it sends, posts, uploads, charges, or deploys."],
  ];
  return `
    <section class="worker-flow-card">
      <div>
        <p class="worker-kicker">How work moves</p>
        <h4>Phantom routes the work. You approve the moves.</h4>
      </div>
      <div class="worker-flow-steps">
        ${steps.map(([titleText, body]) => `<article><b>${esc(titleText)}</b><span>${esc(body)}</span></article>`).join("")}
      </div>
    </section>`;
}

function renderWorkerRoutingPanel({ realPrepared, pendingApprovals, ledgerSignalCount, baselineOnline, jobsLogged, mappedCount, departmentCount }) {
  const cards = [
    ["Route", "Phantom picks the right worker for the job.", `${baselineOnline || "—"} online`],
    ["Remember", "Workspace rules and preferences guide the answer.", `${mappedCount} mapped`],
    ["Prepare", realPrepared ? "Workers have staged work waiting for review." : "Workers are standing by with clean queues.", realPrepared ? `${realPrepared} staged` : "clean queue"],
    ["Prove", jobsLogged ? "The ledger shows real work moved in the last 24 hours." : "No fake motion. Signals appear only when work is logged.", jobsLogged ? `${jobsLogged} jobs · 24h` : "ledger quiet"],
  ];
  return `
    <section class="worker-routing-panel" aria-label="How Phantom routes work">
      <div>
        <p class="worker-kicker">PhantomOps</p>
        <h4>The force is already assembled.</h4>
        <p>Ask for an outcome and Phantom routes it through workers, memory, approvals, and proof. Capacity is mapped all the time; activity is counted only when the ledger proves it.</p>
      </div>
      <div class="worker-routing-cards">
        ${cards.map(([titleText, body, meta]) => `
          <article>
            <span>${esc(meta)}</span>
            <b>${esc(titleText)}</b>
            <p>${esc(body)}</p>
          </article>`).join("")}
      </div>
      <div class="worker-routing-proof">
        <span><b>${mappedCount}</b> mapped workers</span>
        <span><b>${departmentCount}</b> departments covered</span>
        <span><b>${pendingApprovals || "clear"}</b> approval queue</span>
        <span><b>${ledgerSignalCount || "quiet"}</b> verified signals</span>
      </div>
    </section>`;
}

function workerParentMatchesFilter(worker, subagents = [], cells = []) {
  if (workerUi.filter === "all" || workerUi.filter === "employees") return true;
  if (workerUi.filter === "subagents") return subagents.length > 0;
  if (workerUi.filter === "cells") return cells.length > 0;
  if (workerUi.filter === "approval") {
    return worker.status === "waiting-approval"
      || subagents.some((subagent) => subagent.status === "waiting-approval")
      || cells.some((cell) => cell.status === "waiting-approval");
  }
  return worker.department.toLowerCase().replace(/\s+/g, "-") === workerUi.filter;
}

function groupWorkersByDepartment(workers) {
  const groups = new Map();
  workers.forEach((worker) => {
    if (!groups.has(worker.department)) groups.set(worker.department, []);
    groups.get(worker.department).push(worker);
  });
  return [...groups.entries()].sort(([left], [right]) => left.localeCompare(right));
}

function shortSubagentFocus(subagent) {
  return String(subagent.current_task || subagent.focus || "")
    .replace(/\s*Parent (worker|subagent):.*$/i, "")
    .trim();
}

function workerLayerCounts(cells) {
  return cells.reduce((counts, cell) => {
    const layer = cell.neural_layer || "mapped";
    counts[layer] = (counts[layer] || 0) + 1;
    return counts;
  }, {});
}

function renderWorkerNetworkPanel(worker, subagents, cellsBySubagent, rootCells) {
  const layerCounts = workerLayerCounts(rootCells);
  const layers = ["input", "memory", "reasoning", "draft", "review", "safety", "routing", "ledger"];
  const paths = subagents.map((subagent) => {
    const cells = cellsBySubagent.get(subagent.worker_id) || [];
    const first = cells[0]?.display_name || `${subagent.display_name} intake`;
    const last = cells[cells.length - 1]?.display_name || `${subagent.display_name} receipt`;
    return { subagent, first, last, count: cells.length };
  });
  return `
    <div class="worker-network-panel">
      <div class="worker-network-head">
        <b>${esc(worker.display_name)} worker map</b>
        <span>${rootCells.length} helper lanes · ${subagents.length} subagents · ${paths.length * 2} routes</span>
      </div>
      <div class="worker-layer-grid">
        ${layers.map((layer) => `<span><b>${layerCounts[layer] || 0}</b><i>${esc(layer)}</i></span>`).join("")}
      </div>
      <div class="worker-synapse-list">
        ${paths.map(({ subagent, first, last, count }) => `
          <article>
            <b>${esc(subagent.display_name)}</b>
            <p>${esc(first)} -> ${esc(last)}</p>
            <span>${count} helper lanes</span>
          </article>`).join("")}
      </div>
    </div>`;
}

function workerTabContent(worker, subagents, cellsBySubagent, rootCells, activeTab) {
  if (activeTab === "subagents") {
    return `
      <div class="worker-subagent-list" role="list">
        ${subagents.map((subagent) => `
          <article class="worker-subagent-row worker-${esc(subagent.status)}" role="listitem">
            <span class="wf-avatar wf-avatar-${esc(subagent.avatar?.tone || subagent.status)}">${esc(subagent.avatar?.initials || workerInitials(subagent.display_name))}</span>
            <div>
              <b>${esc(subagent.display_name)}</b>
              <i>${esc(subagent.role)} · ${esc(workerStatusLabel(subagent.status))} · ${(cellsBySubagent.get(subagent.worker_id) || []).length} helper lanes</i>
              <p>${esc(shortSubagentFocus(subagent))}</p>
            </div>
          </article>`).join("")}
      </div>`;
  }

  if (activeTab === "network") return renderWorkerNetworkPanel(worker, subagents, cellsBySubagent, rootCells);

  if (activeTab === "safety") {
    return `
      <div class="worker-tab-copy">
        <b>Approval-safe lane</b>
        <p>${esc(worker.display_name)} and the attached subagents can organize, research, draft, review, and prepare work. Anything external still comes back to you before it sends, posts, uploads, charges, deploys, or changes access.</p>
        <div class="worker-safe-row">
          <span>No outside action alone</span>
          <span>Owner approval stays required</span>
          <span>Client-facing changes stay gated</span>
        </div>
      </div>`;
  }

  if (activeTab === "activity") {
    return `
      <div class="worker-tab-copy">
        <b>Current lane signal</b>
        <p>${esc(worker.last_active_at || "No ledger activity")} · ${esc(workerStatusLabel(worker.status))}. This view shows mapped capability plus local activity signals only.</p>
        <div class="worker-detail-stats">
          <span><b>${subagents.length}</b><i>subagents attached</i></span>
          <span><b>${rootCells.length}</b><i>helper lanes mapped</i></span>
          <span><b>${worker.has_activity ? "live" : "ready"}</b><i>activity signal</i></span>
          <span><b>${worker.approvals_required || 0}</b><i>approvals waiting</i></span>
        </div>
      </div>`;
  }

  return `
    <div class="worker-tab-copy">
      <b>${esc(worker.current_task)}</b>
      <p>Phantom routes matching work to this lead worker, then uses mapped helper lanes for signal, research, planning, drafting, QA, relay, proof, ledger, and feedback. These lanes are contracts unless a real route or ledger event activates them.</p>
      <div class="worker-detail-stats">
        <span><b>${esc(worker.department)}</b><i>department</i></span>
        <span><b>${subagents.length}</b><i>subagents</i></span>
        <span><b>${rootCells.length}</b><i>helper lanes</i></span>
        <span><b>${esc(worker.metric_source || "topology")}</b><i>metric source</i></span>
      </div>
    </div>`;
}

function renderWorkerExpansion(worker, subagents, cellsBySubagent, rootCells) {
  const tabs = [
    ["overview", "Overview"],
    ["subagents", "Subagents"],
    ["network", "Network"],
    ["safety", "Safety"],
    ["activity", "Activity"],
  ];
  const activeTab = tabs.some(([id]) => id === workerUi.tab) ? workerUi.tab : "overview";
  return `
    <div class="worker-shell-expand">
      <div class="worker-tab-row" role="tablist" aria-label="${esc(worker.display_name)} details">
        ${tabs.map(([id, label]) => `
          <button class="worker-tab ${activeTab === id ? "is-active" : ""}" data-act="worker-tab" data-id="${esc(worker.worker_id)}" data-tab="${esc(id)}" role="tab" aria-selected="${activeTab === id ? "true" : "false"}">${esc(label)}</button>`).join("")}
        <button class="worker-tab worker-tab-collapse" data-act="worker-collapse" data-id="${esc(worker.worker_id)}">Collapse</button>
      </div>
      <div class="worker-tab-panel" role="tabpanel">
        ${workerTabContent(worker, subagents, cellsBySubagent, rootCells, activeTab)}
      </div>
    </div>`;
}

function renderWorkerShell(worker, subagents, cellsBySubagent, rootCells) {
  const selected = workerUi.selectedId === worker.worker_id;
  const mapPct = Math.max(8, Math.min(100, Math.round((rootCells.length / Math.max(1, rootCells.length + subagents.length)) * 100)));
  return `
    <article class="worker-shell-card worker-${esc(worker.status)} ${selected ? "is-open" : ""}">
      <button class="worker-shell-main" data-act="worker-select" data-id="${esc(worker.worker_id)}" aria-expanded="${selected ? "true" : "false"}">
        <span class="wf-avatar wf-avatar-${esc(worker.avatar?.tone || worker.status)}">${esc(worker.avatar?.initials || workerInitials(worker.display_name))}</span>
        <span class="worker-shell-name">
          <b>${esc(worker.display_name)}</b>
          <i>${esc(worker.role)}</i>
        </span>
        <span class="worker-shell-meta">
          <b>${rootCells.length}</b>
          <i>lanes</i>
        </span>
        <span class="worker-shell-status"><span></span>${esc(workerStatusLabel(worker.status))}</span>
      </button>
      <div class="worker-shell-bar" aria-hidden="true" title="Worker map density, not live workload"><i style="--worker-cap:${mapPct}%"></i></div>
      ${selected ? renderWorkerExpansion(worker, subagents, cellsBySubagent, rootCells) : ""}
    </article>`;
}

function buildWorkerGraph(allWorkers) {
  const subagentsByParent = new Map();
  const cellsBySubagent = new Map();
  const cellsByRoot = new Map();
  allWorkers.filter((worker) => worker.worker_type === "subagent").forEach((subagent) => {
    const key = subagent.parent_id || "";
    if (!subagentsByParent.has(key)) subagentsByParent.set(key, []);
    subagentsByParent.get(key).push(subagent);
  });
  allWorkers.filter((worker) => worker.worker_type === "cell").forEach((cell) => {
    const subagentKey = cell.parent_id || "";
    const rootKey = cell.root_parent_id || "";
    if (!cellsBySubagent.has(subagentKey)) cellsBySubagent.set(subagentKey, []);
    if (!cellsByRoot.has(rootKey)) cellsByRoot.set(rootKey, []);
    cellsBySubagent.get(subagentKey).push(cell);
    cellsByRoot.get(rootKey).push(cell);
  });
  return { subagentsByParent, cellsBySubagent, cellsByRoot };
}

function renderWorkerDirectory(parentWorkers, allWorkers) {
  const { subagentsByParent, cellsBySubagent, cellsByRoot } = buildWorkerGraph(allWorkers);
  const filteredParents = parentWorkers.filter((worker) =>
    workerParentMatchesFilter(worker, subagentsByParent.get(worker.worker_id) || [], cellsByRoot.get(worker.worker_id) || []));
  if (!filteredParents.some((worker) => worker.worker_id === workerUi.selectedId)) {
    workerUi.selectedId = "";
    workerUi.tab = "overview";
  }
  const groups = groupWorkersByDepartment(filteredParents);
  return `
    <section class="worker-directory" aria-label="Worker directory">
      ${groups.map(([department, group]) => `
        <section class="worker-department">
          <div class="worker-department-head">
            <span>${esc(department)}</span>
            <b>${group.length} parent${group.length === 1 ? "" : "s"}</b>
          </div>
          <div class="worker-shell-grid">
            ${group.map((worker) => renderWorkerShell(
              worker,
              subagentsByParent.get(worker.worker_id) || [],
              cellsBySubagent,
              cellsByRoot.get(worker.worker_id) || [],
            )).join("")}
          </div>
        </section>`).join("") || empty("No workers match this filter.")}
    </section>`;
}

function renderWorkerDrawer(worker, subagents, cellsBySubagent, rootCells) {
  return `
    <div class="worker-drawer-backdrop" data-act="worker-collapse" aria-hidden="true"></div>
    <aside class="worker-drawer" role="dialog" aria-label="${esc(worker.display_name)} details">
      <div class="worker-drawer-head">
        <span class="wf-avatar wf-avatar-${esc(worker.avatar?.tone || worker.status)}">${esc(worker.avatar?.initials || workerInitials(worker.display_name))}</span>
        <div>
          <b>${esc(worker.display_name)}</b>
          <i>${esc(worker.role)} · ${esc(worker.department)}</i>
        </div>
        <span class="worker-shell-status"><span></span>${esc(workerStatusLabel(worker.status))}</span>
      </div>
      ${renderWorkerExpansion(worker, subagents, cellsBySubagent, rootCells)}
    </aside>`;
}

function renderWorkerMapDetail(worker, subagents, cellsBySubagent, rootCells) {
  // No instructional placeholder here - people click things to find out what
  // they do; a permanent "tap a worker" panel just occupies space and says
  // nothing. Show real content or nothing at all.
  if (!worker) return "";
  return `
    <section class="worker-map-detail worker-${esc(worker.status)}" aria-label="${esc(worker.display_name)} selected worker details">
      <div class="worker-map-detail-head">
        <span class="wf-avatar wf-avatar-${esc(worker.avatar?.tone || worker.status)}">${esc(worker.avatar?.initials || workerInitials(worker.display_name))}</span>
        <div>
          <p class="worker-kicker">Selected worker</p>
          <h4>${esc(worker.display_name)}</h4>
          <span>${esc(worker.role)} · ${esc(worker.department)} · ${esc(worker.worker_type === "subagent" ? "Subagent lane" : "Lead worker")}</span>
        </div>
        <span class="worker-shell-status"><span></span>${esc(workerStatusLabel(worker.status))}</span>
      </div>
      ${renderWorkerExpansion(worker, subagents, cellsBySubagent, rootCells)}
    </section>`;
}

function renderWorkforce(el, rerender) {
  ensureWorkerRuntimeScope();
  const allWorkers = buildWorkerRoster();
  const workers = isAdmin() ? allWorkers : allWorkers.filter((worker) => worker.client_visible);
  const validFilters = ["all", "employees", "subagents", "cells", "approval", ...WORKFORCE_FILTERS.slice(1).map((dept) => dept.toLowerCase().replace(/\s+/g, "-"))];
  if (!validFilters.includes(workerUi.filter)) workerUi.filter = "all";
  if (workerUi.view !== "list" && workerUi.view !== "map") workerUi.view = "map";
  const parentWorkers = workers
    .filter((worker) => worker.worker_type === "employee")
    .sort((a, b) => workerSortScore(a) - workerSortScore(b) || a.display_name.localeCompare(b.display_name));
  const pendingApprovals = visible(store.state.approvals).filter((a) => a.status === "pending").length;
  const realPrepared = [
    ...visible(store.state.leads),
    ...visible(store.state.proposals).filter((x) => x.status === "draft"),
    ...visible(store.state.media).filter((x) => x.status !== "delivered"),
    ...visible(store.state.sites).filter((x) => x.status === "draft" || x.status === "publish-ready"),
    ...visible(store.state.bookings).filter((x) => x.status !== "confirmed"),
  ].length;
  const mappedCount = workers.length;
  const ledgerSignalCount = workers.filter((worker) => worker.has_activity).length;
  const parentCount = workers.filter((worker) => worker.worker_type === "employee").length;
  const subagentCount = workers.filter((worker) => worker.worker_type === "subagent").length;
  const neuralCellCount = workers.filter((worker) => worker.worker_type === "cell").length;
  const departmentCount = new Set(workers.map((worker) => worker.department)).size;
  const filters = [
    ["all", "All workers"],
    ["employees", "Workers"],
    ["subagents", "Subagents"],
    ["cells", "Helper lanes"],
    ...WORKFORCE_FILTERS.slice(1).map((dept) => [dept.toLowerCase().replace(/\s+/g, "-"), dept]),
    ["approval", "Approval"],
  ];
  const isMap = workerUi.view === "map";
  const selectedWorker = workerUi.selectedId ? workers.find((worker) => worker.worker_id === workerUi.selectedId) : null;
  const { subagentsByParent, cellsBySubagent, cellsByRoot } = buildWorkerGraph(workers);
  const selectedSubagents = selectedWorker?.worker_type === "employee" ? (subagentsByParent.get(selectedWorker.worker_id) || []) : [];
  const selectedRootCells = selectedWorker?.worker_type === "subagent"
    ? (cellsBySubagent.get(selectedWorker.worker_id) || [])
    : selectedWorker
      ? (cellsByRoot.get(selectedWorker.worker_id) || [])
      : [];
  const runtime = workerRuntime.workforce;
  const baselineOnline = baselineWorkerCount(runtime);
  const jobsLogged = Number(runtime?.summary?.tasks_in_window || 0);

  el.innerHTML = `
    <section class="workers-hero">
      <div>
        <p class="worker-kicker">${isMap ? "Live workforce" : "Worker directory"}</p>
        <h3>${isMap ? "Worker Network" : "All Workers"}</h3>
        <p>${isMap
          ? "See who is available, what is active, and how work routes. Select a worker to inspect its real lanes and safety rules."
          : "Browse lead workers, subagents, helper lanes, and approval boundaries."}</p>
      </div>
      <div class="worker-view-toggle" role="tablist" aria-label="Workers view">
        <button class="worker-view-btn ${isMap ? "is-active" : ""}" data-act="worker-view" data-view="map" role="tab" aria-selected="${isMap ? "true" : "false"}">Network</button>
        <button class="worker-view-btn ${!isMap ? "is-active" : ""}" data-act="worker-view" data-view="list" role="tab" aria-selected="${!isMap ? "true" : "false"}">List view</button>
      </div>
    </section>
    ${workerUi.notice ? `<div class="worker-notice">${esc(workerUi.notice)} <button data-act="worker-notice-close" aria-label="Dismiss worker notice">×</button></div>` : ""}
    ${isMap ? `
      <div class="worker-map-view">
        <div class="worker-map-summary" aria-label="Live workforce summary">
          <span><i></i><b>${workerRuntime.state === "ready" ? baselineOnline : "—"}</b><small>baseline online</small></span>
          <span><b>${workerRuntime.state === "ready" ? jobsLogged : "—"}</b><small>jobs · 24h</small></span>
          <span><b>${mappedCount.toLocaleString()}</b><small>capacity mapped</small></span>
          <span class="${pendingApprovals ? "needs-attention" : ""}"><b>${pendingApprovals || "Clear"}</b><small>approval queue</small></span>
        </div>
        <div class="worker-map-layout ${selectedWorker ? "has-selection" : ""}">
          ${renderWorkerMesh(workers, runtime, subagentsByParent, cellsBySubagent)}
          ${renderWorkerMapDetail(selectedWorker, selectedSubagents, cellsBySubagent, selectedRootCells)}
        </div>
      </div>
    ` : `
      ${renderBaselineWorkers(runtime)}
      <div class="worker-scale">
        <span><b>${workerRuntime.state === "ready" ? baselineOnline : "—"}</b> baseline online</span>
        <span><b>${workerRuntime.state === "ready" ? jobsLogged : "—"}</b> jobs logged</span>
        <span><b>${mappedCount}</b> workers mapped</span>
        <span><b>${parentCount}</b> lead workers</span>
        <span><b>${subagentCount}</b> subagents</span>
        <span><b>${neuralCellCount}</b> helper lanes</span>
        <span><b>${departmentCount}</b> departments covered</span>
      </div>
      ${renderWorkerRoutingPanel({ realPrepared, pendingApprovals, ledgerSignalCount, baselineOnline, jobsLogged, mappedCount, departmentCount })}
      <div class="worker-metrics">
        <div class="worker-metric-primary"><span>Force Online</span><b>${workerRuntime.state === "ready" ? baselineOnline : "—"}</b></div>
        <div><span>Jobs Logged · 24h</span><b>${workerRuntime.state === "ready" ? jobsLogged : "—"}</b></div>
        <div><span>Workers Mapped</span><b>${mappedCount}</b></div>
        <div><span>Lead Workers</span><b>${parentCount}</b></div>
        <div><span>Subagents</span><b>${subagentCount}</b></div>
        <div><span>Helper Lanes</span><b>${neuralCellCount}</b></div>
        <div><span>Queue State</span><b>${realPrepared ? `${realPrepared} staged` : "Clear"}</b></div>
        <div><span>Approval Queue</span><b>${pendingApprovals || "Clear"}</b></div>
        <div><span>Departments Covered</span><b>${departmentCount}</b></div>
      </div>
      <div class="worker-filter-row">
        ${filters.map(([id, label]) => `<button class="worker-filter ${workerUi.filter === id ? "is-active" : ""}" data-act="worker-filter" data-filter="${esc(id)}" aria-pressed="${workerUi.filter === id ? "true" : "false"}">${esc(label)}</button>`).join("")}
      </div>
      ${renderWorkerDirectory(parentWorkers, workers)}
    `}`;
  bindActions(el, {
    "worker-runtime-retry": () => {
      workerRuntime.state = "idle";
      workerRuntime.error = "";
      rerender();
    },
    "worker-view": (_id, button) => {
      const nextView = button.dataset.view === "list" ? "list" : "map";
      if (nextView === "map" && workerUi.view !== "map") workerWebUi._needsFit = true;
      workerUi.view = nextView;
      workerUi.selectedId = "";
      rerender();
    },
    "worker-web-fit": () => {
      workerWebUi._needsFit = true;
      workerWebUi.search = "";
      rerender();
    },
    "worker-filter": (_id, button) => { workerUi.filter = button.dataset.filter || "all"; rerender(); },
    "worker-notice-close": () => { workerUi.notice = ""; rerender(); },
    "worker-preview-close": () => { workerUi.preview = null; rerender(); },
    "worker-select": (id) => {
      workerUi.selectedId = workerUi.selectedId === id ? "" : (id || workerUi.selectedId);
      workerUi.tab = "overview";
      workerUi.preview = null;
      // Selecting an employee/subagent reveals its subagents fresh into the
      // DOM - re-fit so they're actually visible instead of landing wherever
      // the current pan/zoom happens to be pointed.
      workerWebUi._needsFit = true;
      rerender();
    },
    "worker-collapse": () => {
      workerUi.selectedId = "";
      workerUi.tab = "overview";
      rerender();
    },
    "worker-tab": (id, button) => {
      workerUi.selectedId = id || workerUi.selectedId;
      workerUi.tab = button.dataset.tab || "overview";
      rerender();
    },
    "worker-preview": (id, button) => {
      const action = button.dataset.preview || "action";
      workerUi.preview = { workerId: id || null, kind: action };
      workerUi.notice = "";
      rerender();
    },
  });
  if (isMap) wireWorkerWeb(el, rerender);
  if (workerRuntime.state === "idle") {
    loadWorkerRuntime().finally(() => rerender());
  }
}

/* ============================= APPROVALS ============================= */
const approvalChangesFormOpen = new Set();

function queueWorkspaceApproval(approval) {
  store.state.approvals.unshift(approval);
  if (!approvalServerAvailable()) return approval;
  createServerWorkspaceApproval(approval).then((result) => {
    if (!result?.approval) return;
    Object.assign(approval, result.approval);
    approvalUi.notice = "Server approvals saved. Decisions change state only; nothing executes here.";
    store.save();
  }).catch((error) => {
    approvalUi.notice = error?.message || "Server approval save failed; the local request remains available.";
  });
  return approval;
}

function hydrateWorkspaceApprovalRecords(rerender) {
  const tenant = activeOrgId() || "";
  if (!approvalServerAvailable() || !tenant || approvalUi.loadedTenant === tenant || approvalUi.loadingTenant === tenant) return;
  approvalUi.loadingTenant = tenant;
  loadWorkspaceApprovals().then((payload) => {
    if (tenant !== currentTenantId()) return;
    if (!payload?.ok) return;
    const serverApprovals = payload.document?.approvals || [];
    approvalUi.serverAudit = payload.document?.audit || [];
    const retainedLocal = store.state.approvals.filter((approval) => approval.ws !== tenant || !approval.serverBacked);
    store.state.approvals = [...serverApprovals, ...retainedLocal];
    approvalUi.loadedTenant = tenant;
    approvalUi.notice = "Server approvals saved. Decisions change state only; nothing executes here.";
    store.save();
    rerender();
  }).catch((error) => {
    approvalUi.notice = error?.message || "Server approvals are unavailable; local requests remain visible.";
  }).finally(() => {
    if (approvalUi.loadingTenant === tenant) approvalUi.loadingTenant = "";
  });
}

function hydrateServerRunRecords(rerender) {
  const tenant = activeOrgId() || "";
  if (!isDatabaseSession() || !tenant || approvalUi.runLoadedTenant === tenant || approvalUi.runLoadingTenant === tenant) return;
  approvalUi.runLoadingTenant = tenant;
  fetchOrgRuns(50).then((runs) => {
    if (tenant !== currentTenantId()) return;
    approvalUi.serverRuns = runs;
    approvalUi.runLoadedTenant = tenant;
    rerender();
  }).catch(() => {
    approvalUi.notice = "Recent server execution evidence is temporarily unavailable.";
  }).finally(() => {
    if (approvalUi.runLoadingTenant === tenant) approvalUi.runLoadingTenant = "";
  });
}

function applyApprovalSideEffects(id, approved, options = {}) {
  resolveApproval(id, approved, options);
  return visible(store.state.approvals).find((approval) => approval.id === id) || null;
}

function decideWorkspaceApprovalRecord(id, approved, options = {}) {
  const approval = applyApprovalSideEffects(id, approved, options);
  if (!approval?.serverBacked || !approvalServerAvailable()) return;
  decideServerWorkspaceApproval(id, {
    status: approval.status,
    ownerNotes: approval.ownerNotes || "",
    decision: approval.decision || "",
  }).catch((error) => {
    approvalUi.notice = error?.message || "Server approval decision failed; local state was preserved.";
  });
}
/* Server approvals: awaiting_approval agent runs for the active org —
   REAL external actions held by the backend until an org owner/admin (or
   the super-admin) decides. Rendered only for database-auth sessions;
   fetched live, never fabricated. */
async function hydrateServerApprovals(el, rerender) {
  const tenant = currentTenantId();
  const mount = el.querySelector("[data-server-approvals]");
  if (!mount) return;
  const [runs, recentRuns] = await Promise.all([
    fetchServerApprovals().catch(() => []),
    fetchOrgRuns(12).catch(() => []),
  ]);
  if (!document.body.contains(mount) || tenant !== currentTenantId()) return;
  approvalUi.serverRuns = recentRuns;
  const manager = canManageActiveOrg();
  mount.innerHTML = `
    <h3 class="ws-subhead">Verified server actions</h3>
    ${runs.length ? `<div class="stack">
      ${runs.map((run) => `
        <article class="record record-wide approval-card">
          <div class="record-top"><h4>${esc(run.title)}</h4><i class="record-time">${ago(run.created_at)}</i></div>
          <p class="record-notes">${esc(run.expected_effect || run.request)}</p>
          <p class="record-sub">Requested by ${esc(run.requested_by)} · target: ${esc(run.workspace || run.module || "organization")} · scope: ${esc(run.scope)} · estimated cost: ${run.cost_estimate_usd == null ? "not supplied" : `$${Number(run.cost_estimate_usd).toFixed(4)}`} · deadline: ${run.approval_deadline ? esc(new Date(run.approval_deadline).toLocaleString()) : "none"}</p>
          ${manager ? `
          <div class="record-actions">
            <button class="btn btn-good" data-server-run-approve="${esc(run.id)}">Approve &amp; execute</button>
            <button class="btn btn-quiet" data-server-run-reject="${esc(run.id)}">Reject</button>
          </div>` : `<p class="record-sub">Waiting for a business owner or admin to decide.</p>`}
        </article>`).join("")}
    </div>` : `<p class="ops-inline-state">No verified external action is waiting. The execution queue is clear.</p>`}
    ${recentRuns.length ? `<h3 class="ws-subhead">Recent execution evidence</h3><div class="stack">
      ${recentRuns.slice(0, 6).map((run) => {
        const effect = run.receipt?.actual_effect || run.error || run.events?.at(-1)?.detail || "No execution receipt recorded yet.";
        return `<article class="record record-wide ops-record">
          <div class="record-top"><h4>${esc(run.title || run.operation)}</h4>${chip(run.state)}<i class="record-time">${ago(run.updated_at || run.created_at)}</i></div>
          <p class="record-notes">${esc(effect)}</p>
          <p class="record-sub">run ${esc(run.id)} · requested by ${esc(run.requested_by || "system")} · target ${esc(run.workspace || run.module || "organization")} · receipt ${run.receipt?.receipt_id ? esc(run.receipt.receipt_id) : "not issued"}</p>
        </article>`;
      }).join("")}
    </div>` : ""}`;
  mount.querySelectorAll("[data-server-run-approve]").forEach((btn) => {
    btn.onclick = async () => {
      btn.disabled = true;
      const result = await decideServerRun(btn.dataset.serverRunApprove, true);
      pushActivity("Approval Desk", result.ok ? "approved a server action — executing now." : `server approval failed: ${result.error}.`);
      store.save();
      rerender();
    };
  });
  mount.querySelectorAll("[data-server-run-reject]").forEach((btn) => {
    btn.onclick = async () => {
      const reason = prompt("Why is this rejected? (recorded on the run)") || undefined;
      btn.disabled = true;
      const result = await decideServerRun(btn.dataset.serverRunReject, false, reason);
      pushActivity("Approval Desk", result.ok ? "rejected a server action — nothing executed." : `server rejection failed: ${result.error}.`);
      store.save();
      rerender();
    };
  });
}

export function renderApprovals(el, rerender) {
  hydrateWorkspaceApprovalRecords(rerender);
  const pending = visible(store.state.approvals).filter((a) => a.status === "pending");
  const done = visible(store.state.approvals).filter((a) => a.status !== "pending").slice(0, 6);
  el.innerHTML = `
    <div class="ws-toolbar"><p class="ws-note">${esc(approvalUi.notice || "Automation decisions appear here only when PhantomBot needs a human call: sends, bookings, publishing, paid generation, invoices, and deploys.")} Drafting never waits on you. A decision updates workflow state only; external execution still requires its verified connector.</p></div>
    ${isDatabaseSession() ? `<div data-server-approvals></div>` : ""}
    ${pending.length ? `<div class="stack">
      ${pending.map((a) => `
        <article class="record record-wide approval-card">
          <button class="record-x" data-act="remove" data-id="${a.id}" aria-label="Remove approval request">×</button>
          <div class="record-top">${wsTag(a.ws)}<h4>${esc(a.title)}</h4><i class="record-time">${ago(a.at)}</i></div>
          <p class="record-notes">${esc(a.detail)}</p>
          <p class="record-sub">Prepared by ${esc(a.requestedBy)} · goes to: ${esc(a.ws)} · action: ${esc(a.type)}</p>
          ${approvalChangesFormOpen.has(a.id) ? `
          <form class="approval-changes-form" data-act-changes-form="${a.id}">
            <label>What should change?</label>
            <textarea data-changes-notes rows="2" placeholder="Tell the worker what to fix before this goes out…" required></textarea>
            <div class="record-actions">
              <button class="btn btn-primary" type="submit" data-changes-decision="approve">Send back — approve once fixed</button>
              <button class="btn btn-quiet" type="submit" data-changes-decision="disapprove">Send back — no, needs rework</button>
              <button class="btn btn-quiet" type="button" data-act="cancel-changes" data-id="${a.id}">Cancel</button>
            </div>
          </form>` : `
          <div class="record-actions">
            <button class="btn btn-good" data-act="approve" data-id="${a.id}">Approve</button>
            <button class="btn btn-quiet" data-act="approve-changes" data-id="${a.id}">Approve with changes</button>
            <button class="btn btn-quiet" data-act="decline" data-id="${a.id}">Disapprove</button>
            <button class="btn btn-quiet" data-act="decline-changes" data-id="${a.id}">Disapprove with changes</button>
          </div>`}
        </article>`).join("")}
    </div>` : empty("Queue is clear. Nothing is waiting for approval.")}
    ${done.length ? `<h3 class="ws-subhead">Recent decisions</h3><div class="stack">
      ${done.map((a) => `<article class="record record-row"><button class="record-x" data-act="remove" data-id="${a.id}" aria-label="Remove approval record">×</button>${wsTag(a.ws)}<h4>${esc(a.title)}</h4>${chip(a.status)}${a.ownerNotes ? `<p class="record-sub">Owner notes: ${esc(a.ownerNotes)}</p>` : ""}</article>`).join("")}
    </div>` : ""}`;
  bindActions(el, {
    approve: (id) => { decideWorkspaceApprovalRecord(id, true); rerender(); },
    decline: (id) => { decideWorkspaceApprovalRecord(id, false); rerender(); },
    "approve-changes": (id) => { approvalChangesFormOpen.add(id); rerender(); },
    "decline-changes": (id) => { approvalChangesFormOpen.add(id); rerender(); },
    "cancel-changes": (id) => { approvalChangesFormOpen.delete(id); rerender(); },
    remove: (id) => {
      const a = visible(store.state.approvals).find((item) => item.id === id);
      store.state.approvals = store.state.approvals.filter((item) => item.id !== id || item.ws !== currentWs());
      approvalChangesFormOpen.delete(id);
      if (a) pushActivity("Approval Desk", `removed approval request: ${a.title}.`, a.ws);
      if (a?.serverBacked && approvalServerAvailable()) deleteServerWorkspaceApproval(id).catch((error) => { approvalUi.notice = error?.message || "Server approval delete failed."; });
      store.save(); rerender();
    },
  });
  el.querySelectorAll("[data-act-changes-form]").forEach((form) => {
    form.onsubmit = (event) => {
      event.preventDefault();
      const id = form.dataset.actChangesForm;
      const notes = form.querySelector("[data-changes-notes]")?.value.trim();
      const approved = event.submitter?.dataset.changesDecision === "approve";
      if (!notes) return;
      decideWorkspaceApprovalRecord(id, approved, { changesRequested: true, notes });
      approvalChangesFormOpen.delete(id);
      rerender();
    };
  });
  if (isDatabaseSession()) hydrateServerApprovals(el, rerender);
}

/* ============================== PHANTOMOPS ============================== */
function renderAdmin(el, rerender) {
  if (!isAdmin()) { el.innerHTML = empty("This area belongs to your PhantomForce operator."); return; }
  const lanes = [
    ["Workforce intelligence", "ready", "planning / spec / build lanes loaded"],
    ["Memory & context", "ready", "backend context store reachable"],
    ["Model lanes A/B/C", "ready", "operator lanes standing by"],
    ["Automation lane", "setup-ready", "workflow runner ready for owner setup"],
    ["Media generation lane", "owner-controlled", "paid credits stay under owner control"],
    ["Private access gateway", "active", "admin + employee hosts enforced upstream"],
  ];
  el.innerHTML = `
    <div class="ws-toolbar">
      <p class="ws-note">Owner controls, diagnostics, and connector readiness. Clients only see what you choose to expose.</p>
    </div>
    <div data-production-core-panel></div>
    <h3 class="ws-subhead">Active control layer</h3>
    <p class="ws-note">Every tool is mapped to a Phantom desk. “Ready” means available to the owner; external sends, paid runs, and account changes still need the right connector and owner mode.</p>
    ${renderToolSpineCards()}
    <h3 class="ws-subhead">Workspace states</h3>
    <div class="stack">
      ${store.state.workspaces.map((w) => {
        const leads = store.state.leads.filter((l) => l.ws === w.id && !["won", "lost"].includes(l.status)).length;
        const appr = store.state.approvals.filter((a) => a.ws === w.id && a.status === "pending").length;
        const props = store.state.proposals.filter((p) => p.ws === w.id && ["draft", "sent-ready"].includes(p.status)).length;
        return `<article class="record record-row"><h4>${esc(w.name)}</h4><p class="record-sub">${esc(w.tagline)}</p>
          <span class="admin-ws-stats">${leads} open leads · ${props} live proposals · ${appr} pending approvals</span></article>`;
      }).join("")}
    </div>
    <h3 class="ws-subhead">Owner-only lanes</h3>
    <div class="card-grid">
      ${lanes.map(([name, state, note]) => `
        <article class="record"><div class="record-top"><h4>${esc(name)}</h4>${chip(["ready", "active", "setup-ready", "owner-controlled"].includes(state) ? "approved" : "pending")}</div>
        <p class="record-sub">${esc(note)}</p></article>`).join("")}
    </div>
    <h3 class="ws-subhead">Access</h3>
    <div class="stack">
      <article class="record record-wide">
        ${kv("Business Manager host", "<code>app.phantomforce.online</code> — verified platform owner tools")}
        ${kv("Team Workspace host", "<code>app.phantomforce.online</code> — focused workspace view, permission-scoped")}
        ${kv("Gateway", "private access gateway sits in front of both — auth is enforced there, never weakened here")}
      </article>
    </div>
    <h3 class="ws-subhead">Diagnostics</h3>
    <div class="record-actions">
      <button class="btn btn-quiet" data-act="reset">Reset local Phantom data</button>
      <span class="hint-inline">Clears local records and returns to a brand-new empty account. Local only.</span>
    </div>`;
  bindActions(el, {
    reset: () => { if (confirm("Reset local Phantom data to a blank account?")) { store.reset(); rerender(); } },
  });
  void mountProductionCorePanel(el.querySelector("[data-production-core-panel]"));
}

/* ============================ PHANTOM CONSOLE ============================ */
/* Full-screen conversation surface — history handled by main.js, this is the shell. */
function renderPhantom(el) {
  el.innerHTML = `
    <div class="phantom-console">
      <div class="phantom-log" data-phantom-log></div>
      <form class="speakline" data-phantom-form>
        <span class="speak-caret">›</span>
        <input type="text" data-phantom-input autocomplete="off" spellcheck="false" placeholder="What do you want PhantomForce to do?" aria-label="Command PhantomForce" />
      </form>
    </div>`;
}

/* ============================ REGISTRY ============================ */
export const WORKSPACE_DEFS = {
  phantom: { title: "Phantom AI", kicker: "Business command surface", render: renderPhantom },
  leads: { title: "CRM", kicker: "", render: renderRelationships },
  followup: { title: "CRM", kicker: "", render: renderLegacyFollowUpRoute },
  comms: { title: "Comms", kicker: "Permission-aware drafts and send readiness", render: renderComms },
  clients: { title: "CRM", kicker: "", render: renderLegacyClientsRoute },
  proposals: { title: "Offers", kicker: "Quotes, scopes, and deal math", render: renderProposals },
  reviews: { title: "Offers to review", kicker: "Review requests and proof", render: renderReviews },
  bookings: { title: "Bookings", kicker: "Schedule desk", render: renderBookings },
  money: { title: "Quotes & Money", kicker: "Cash, offers, and review", render: renderAccounting },
  memory: { title: "Memory", kicker: "Context intelligence database", render: renderMemory },
  workforce: { title: "Workforce", kicker: "Business ops network", render: renderWorkforce },
  runtime: { title: "Runtime & Devices", kicker: "Worker evidence, device context and capability definitions", render: renderRuntime },
  audit: { title: "Audit Log", kicker: "Tenant-scoped actor and execution evidence", render: renderAuditLog },
  auditlog: { title: "Organization Audit", kicker: "Verified organization receipts", render: renderOrganizationAuditLog, adminOnly: true },
  notifications: { title: "Notifications", kicker: "Prioritized business attention queue", render: renderNotifications },
  adminos: { title: "PhantomOps", kicker: "Operator controls", render: renderAdmin, adminOnly: true },
};

/* Mission-grid widgets: id → live stat line. Scales by adding entries. */
export function missionWidgets() {
  const leads = visible(store.state.leads);
  const openLeads = leads.filter((l) => !["won", "lost"].includes(l.status));
  const dueLeads = leads.filter((l) => ["new", "follow-up"].includes(l.status) && daysUntil(l.due) <= 0);
  const m = moneyView();
  const pend = visible(store.state.approvals).filter((a) => a.status === "pending");
  const pages = visible(store.state.sites);
  const revs = visible(store.state.reviews).filter((r) => r.status !== "published-ready");
  const bks = visible(store.state.bookings).filter((b) => b.status !== "confirmed");
  const activeTools = (store.state.toolSpine || []).filter((tool) => ["active", "standby", "gated", "sandbox", "setup-ready", "planning", "available", "owner-controlled"].includes(tool.mode)).length;
  const workerRoster = buildWorkerRoster();
  const onlineWorkers = workerRoster.filter((worker) => worker.status !== "offline");
  const subagentCount = workerRoster.filter((worker) => worker.worker_type === "subagent").length;
  const neuralCellCount = workerRoster.filter((worker) => worker.worker_type === "cell").length;
  const automationRisk = getAutomationRiskSummary();

  const w = [
    { id: "leads", icon: "◉", title: "Client CRM", stat: `${openLeads.length} open`, sub: dueLeads.length ? `${dueLeads.length} due today` : "client memory current", alert: dueLeads.length > 0 },
    { id: "sites", icon: "▦", title: "Site Portfolio", stat: `${pages.length} site${pages.length === 1 ? "" : "s"}`, sub: `${pages.filter((p) => p.domain || p.url || p.design?.existingUrl).length} domain${pages.filter((p) => p.domain || p.url || p.design?.existingUrl).length === 1 ? "" : "s"}`, alert: false },
    { id: "bookings", icon: "◷", title: "Bookings", stat: `${bks.length} pending`, sub: "drafts & confirmations", alert: false },
    { id: "money", icon: "◈", title: "Quotes & Money", stat: m.transactions.length ? moneySigned(m.netCash) : `${m.open.length} offer${m.open.length === 1 ? "" : "s"}`, sub: `${m.transactions.length} transactions · ${revs.length} to review`, alert: false },
    { id: "workforce", icon: "⬢", title: "Workforce", stat: `${onlineWorkers.length} workers`, sub: isAdmin() ? `${subagentCount} subagents · ${neuralCellCount} helper lanes` : "your support team", alert: false },
    { id: "automation", icon: "⌁", title: "Automation Control", stat: `${visible(store.state.agents).filter((agent) => agent.kind === "automation" && agent.status === "active").length} running`, sub: `${pend.length} decision${pend.length === 1 ? "" : "s"} · ${automationRisk.open} exception${automationRisk.open === 1 ? "" : "s"}`, alert: pend.length > 0 || automationRisk.open > 0 },
  ];
  if (isAdmin()) w.push({ id: "adminos", icon: "⌘", title: "PhantomOps", stat: "operator", sub: "workspaces · lanes · access", alert: false });
  return w;
}
