import { store, ctx, session, currentWs, uid, pushActivity } from "./store.js?v=phantom-live-20261226-446";
import { getBusinessProfile } from "./business-profiles.js?v=phantom-live-20261226-446";
import { workPriority, compareWorkPriority } from "./business-priorities.js?v=phantom-live-20261226-446";
import { renderWebsiteSourceSettings } from "./website-source-settings.js?v=phantom-live-20261226-446";
import { renderWorkspaceIntakeSettings } from "./workspace-intake-settings.js?v=phantom-live-20261226-446";
import { renderChannelReadiness } from "./channel-readiness.js?v=phantom-live-20261226-446";
import { renderWorkspacePulse } from "./workspace-pulse.js?v=phantom-live-20261226-446";
import { renderIntakeWorkflows } from "./intake-workflows.js?v=phantom-live-20261226-446";
import { focusBusinessConnection } from "./business-connection-focus.js?v=phantom-live-20261226-446";
import { renderCustomRecordsSummary } from "./custom-records-workspace.js?v=phantom-live-20261226-446";
import { renderProjectRequestDesk } from "./project-request-desk.js?v=phantom-live-20261226-446";
import { renderWorkspaceCalendar } from "./workspace-calendar.js?v=phantom-live-20261226-446";
import { renderWorkspaceFiles } from "./workspace-files.js?v=phantom-live-20261226-446";
import { renderIncomingProjectRequests } from "./incoming-project-requests.js?v=phantom-live-20261226-446";
import { renderStudioDeliverables } from "./studio-source-library.js?v=phantom-live-20261226-446";
import { gearEditorMetadata, gearMatches, gearPageFor, readGearImport, renderGearEditorFields, renderGearInventory } from "./gear-inventory.js?v=phantom-live-20261226-446";

import { renderProjectFinance } from "./project-finance.js?v=phantom-live-20261226-446";
import { renderProjectCampaigns } from "./project-campaigns.js?v=phantom-live-20261226-446";
import { activeOrgRole, canManageActiveOrg, createJobClient, isDatabaseSession } from "./orgs.js?v=phantom-live-20261226-446";
import { mountProjectClientCreate } from "./project-client-create.js?v=phantom-live-20261226-446";
import { invoiceIssuanceToday, validInvoiceIssuedOn } from "./invoice-issuance.js?v=phantom-live-20261226-446";

const mounted = new WeakMap();
const openedEventProjectDrafts = new WeakSet();
const openedInvoiceProjectDrafts = new WeakSet();
const openedMailProjectDrafts = new WeakSet();
const mailDateFormat = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', dateStyle: 'medium' });
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const titleCase = (value) => String(value || "draft").replace(/-/g, " ").replace(/^./, (char) => char.toUpperCase());
const endpoint = "/api/business-workspaces/records";
const unbilledEndpoint = "/api/business-workspaces/chicagoshots/unbilled-projects";
const enterpriseWorkPageSize = 20;
const deliveryQueueFilter = 'due-deliveries';
const unbilledFilter = 'unbilled';
const openDeliveryStages = new Set(['draft', 'preparing', 'review', 'ready']);

export function chicagoShotsDeliveryWindow(today = invoiceIssuanceToday()) {
  if (!validInvoiceIssuedOn(today, today)) return null;
  const horizon = new Date(today + 'T00:00:00Z');
  horizon.setUTCDate(horizon.getUTCDate() + 7);
  const through = horizon.toISOString().slice(0, 10);
  return validInvoiceIssuedOn(through, through) ? { today, through } : null;
}
const projectRecordErrors = new Map([
  ["PROJECT_COMPLETION_DATE_INVALID", "Choose an actual completion date through today in Chicago."],
  ["PROJECT_CLIENT_FINANCE_CONFLICT", "Saved invoices or expenses belong to another client. Keep the current client to save your other changes."],
  ["PROJECT_CLIENT_FINANCE_UNAVAILABLE", "Saved invoices and expenses could not be checked. Retry the client change or keep the current client."],
  ["BUSINESS_CLIENT_NOT_FOUND", "Choose an available CRM contact in this business."],
  ['DELIVERY_PROJECT_UNAVAILABLE', 'This project is unavailable. Refresh the worklist and choose a saved ChicagoShots project.'],
  ['DELIVERY_DATE_REQUIRED', 'Enter the date the deliverable was handed off.'],
  ['DELIVERY_DATE_INVALID', 'Choose an actual delivery date through today in Chicago.'],
  ['DELIVERY_RETRY_CONFLICT', 'This request no longer matches the saved deliverable. Refresh the project to review it.'],
]);
const completedDateFormat = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", dateStyle: "medium" });
const deliveryStatusLabel = status => status === 'complete' ? 'Delivered' : titleCase(status);
const savedRecordIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const scoped = (list, businessId) => (Array.isArray(list) ? list : []).filter((record) => record && record.ws === businessId);
const recordScope = (record) => record?.businessId || record?.tenantId || record?.ws;
const dateLabel = (value) => {
  if (!value) return "No due date";
  const date = new Date(`${String(value).slice(0, 10)}T12:00:00`);
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "No due date";
};

function completedDateMarkup(value) {
  return validInvoiceIssuedOn(value)
    ? `<time datetime="${esc(value)}">${esc(completedDateFormat.format(new Date(value + "T00:00:00Z")))}</time>`
    : "Date not recorded";
}

function deliveryTargetMarkup(value) {
  return validInvoiceIssuedOn(value, '9999-12-31')
    ? `<time datetime="${esc(value)}">${esc(completedDateFormat.format(new Date(value + 'T00:00:00Z')))}</time>`
    : 'No target date';
}

export function validateBusinessWorkItem(profileOrId, item, targetStatus = item.status || "draft") {
  const profile = typeof profileOrId === "object" ? profileOrId : getBusinessProfile(profileOrId);
  const workflow = profile.workflows.find((flow) => flow.kind === item.kind);
  if (!workflow) return "Choose a workflow belonging to this business.";
  if (!String(item.title || "").trim()) return "Add a title for this work.";
  if (!workflow.stages.includes(targetStatus)) return "Choose a stage belonging to this workflow.";
  if (profile.id === "occasionally-odd" && ["order", "product"].includes(item.kind)) {
    const rights = item.metadata?.rightsStatus;
    if (!["original", "pending", "authorized"].includes(rights)) return "Record whether the design is original or requires permission.";
    if (rights === "authorized" && !String(item.metadata?.rightsReference || "").trim()) return "Add the written authorization reference.";
    if (["production", "quality-check", "ready", "complete"].includes(targetStatus) && !["original", "authorized"].includes(rights)) return "Written authorization is required before this design can enter production.";
  }
  return "";
}

export function businessRecordPatch(item, currentRecord) {
  if (!currentRecord || !Number.isInteger(currentRecord.version) || currentRecord.version < 1) throw new Error("Refresh this record before saving.");
  const { kind: _kind, ...patch } = item;
  return { ...patch, expectedVersion: currentRecord.version };
}

export function canManageLocalBusiness(sessionValue) {
  return Boolean(sessionValue && (sessionValue.role === "admin" || ["owner", "admin"].includes(sessionValue.orgRole)));
}

function requestHeaders(businessId) {
  const token = session.token?.();
  return {
    "Content-Type": "application/json", "x-phantomforce-business": businessId,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(ctx.session?.sessionId ? { "x-phantomforce-session": ctx.session.sessionId } : {}),
  };
}

async function request(businessId, path = "", method = "GET", body, signal, source = endpoint) {
  const response = await fetch(`${source}${path}`, {
    method, headers: requestHeaders(businessId), cache: "no-store",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok === false) {
    const code = typeof payload.code === "string" ? payload.code : "";
    const message = projectRecordErrors.get(code) || (response.status === 409
      ? "This record changed. Refresh the worklist and review the current record before saving again."
      : response.status === 401 ? "Sign in again to open these workspace records."
      : response.status === 403 ? "Current workspace access is required for this action."
      : "Workspace records could not be verified. Refresh and try again.");
    throw Object.assign(new Error(message), { status: response.status, code });
  }
  if (payload.tenant_id !== businessId) throw new Error("Business changed. Refresh this workspace before continuing.");
  return payload;
}

function validCalendarEventReference(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      typeof value.calendarId !== 'string' || !value.calendarId || value.calendarId.length > 1024 || /[\u0000-\u001f\u007f]/u.test(value.calendarId) ||
      typeof value.eventId !== 'string' || !/^[A-Za-z0-9_-]{1,1024}$/u.test(value.eventId) ||
      typeof value.title !== 'string' || !value.title.trim() || value.title.length > 300) return false;
  if (value.htmlLink === undefined) return true;
  try {
    const link = new URL(value.htmlLink);
    return link.protocol === 'https:' && !link.username && !link.password &&
      ['calendar.google.com', 'www.google.com'].includes(link.hostname) &&
      /^\/calendar(?:\/u\/\d+)?\/event/u.test(link.pathname);
  } catch { return false; }
}

export async function saveChicagoShotsProjectCalendarEvent({ projectId, googleCalendarEvent, isCurrent } = {}) {
  if (typeof isCurrent !== 'function' || !isCurrent() ||
      typeof projectId !== 'string' || !savedRecordIdPattern.test(projectId) ||
      !validCalendarEventReference(googleCalendarEvent)) return false;
  const list = await request('client-chicagoshots');
  if (!isCurrent()) return false;
  const project = Array.isArray(list.records) ? list.records.find(record => record?.id === projectId &&
    record.kind === 'project' && (record.businessId || record.tenantId || record.ws) === 'client-chicagoshots') : null;
  if (!project || !Number.isSafeInteger(project.version) || project.version < 1) {
    throw new Error('The saved project could not be confirmed. Refresh Projects before linking this calendar event.');
  }
  const links = Array.isArray(project.metadata?.googleCalendarEvents)
    ? project.metadata.googleCalendarEvents.filter(validCalendarEventReference) : [];
  if (links.some(link => link?.calendarId === googleCalendarEvent.calendarId && link?.eventId === googleCalendarEvent.eventId)) return true;
  if (links.length >= 50) throw new Error('This project has reached its saved Google event limit.');
  if (!isCurrent()) return false;
  const updated = await request('client-chicagoshots', `/${encodeURIComponent(projectId)}`, 'PATCH', {
    metadata: { googleCalendarEvents: [...links, googleCalendarEvent] },
    expectedVersion: project.version,
  });
  if (!isCurrent()) return false;
  const saved = updated.record;
  if (!saved || saved.id !== projectId || saved.kind !== 'project' ||
      (saved.businessId || saved.tenantId || saved.ws) !== 'client-chicagoshots' ||
      !Array.isArray(saved.metadata?.googleCalendarEvents) ||
      !saved.metadata.googleCalendarEvents.some(link => link?.calendarId === googleCalendarEvent.calendarId && link?.eventId === googleCalendarEvent.eventId)) {
    throw new Error('Google saved the event, but the project link could not be confirmed.');
  }
  return true;
}

function sectionKinds(section, profile) {
  return ({ projects: ["project", "automation"], bookings: ["shoot"], calendar: ["shoot", "edit", "delivery", "project"], gear: ["gear"], deliverables: ["edit", "delivery", "social"], orders: ["order"], production: ["order", "product"], campaigns: ["campaign"], licensing: ["licensing"] })[section] || profile.workflows.map((flow) => flow.kind);
}

/** Every render captures an immutable business ID. Stale forms/responses cannot write
 * into a newly selected workspace; authenticated errors never fall back to local data. */
export function renderBusinessHub(root, options = {}) {
  const businessId = options.businessId || currentWs();
  const profile = getBusinessProfile(options.profile || businessId);
  const prior = mounted.get(root);
  if (prior) { prior.disposed = true; prior.disposeChildren?.(); }
  const remote = Boolean(session.token?.() || ctx.session?.database || ctx.session?.localCustomer);
  const identity = () => JSON.stringify([session.token?.() || '', ctx.session?.sessionId || '', ctx.session?.userId || '']);
  const capturedIdentity = identity(), enterprise = ['client-chicagoshots', 'hot-flash-docs', 'gridiron-queens'].includes(profile.id);
  const section = String(options.section || "overview").replace(/^business-/, "");
  const chicagoShots = profile.id === "client-chicagoshots";
  const chicagoShotsSavedJobs = chicagoShots && remote && businessId === 'client-chicagoshots';
  const requestDeskOnly = remote && profile.id === 'client-chicagoshots' && section === 'bookings';
  const usesGoogleCalendar = sectionId => remote && profile.id === 'client-chicagoshots' && sectionId === 'calendar';
  const needsWorkspaceRecords = sectionId => !requestDeskOnly && !['channels', 'assets'].includes(sectionId) && !usesGoogleCalendar(sectionId);
  const initialDeliveryWindow = chicagoShotsSavedJobs && section === 'deliverables' ? options.initialDeliveryQueue : null;
  const initialUnbilledWork = chicagoShotsSavedJobs && section === 'projects' && options.initialUnbilledWork && canManageActiveOrg();
  let deliveryWindow = initialDeliveryWindow || chicagoShotsDeliveryWindow();
  const state = {
    businessId, disposed: false, section,
    status: remote && needsWorkspaceRecords(section) ? "loading" : "ready", records: remote ? [] : scoped(store.state.businessWorkItems, businessId),
    canManage: !remote && canManageLocalBusiness(ctx.session), search: "", focus: "all", gearCategory: "all", page: 1,
    filter: initialDeliveryWindow ? deliveryQueueFilter : initialUnbilledWork ? unbilledFilter : 'all',
    type: initialDeliveryWindow ? 'delivery' : 'all', unbilledProjects: new Map(),
    selectedId: "", error: "", notice: "", savedReceipt: null, busy: false, editor: null,
  };
  mounted.set(root, state);
  let intakeController = null, websiteController = null, channelController = null;
  let customSummaryController = null, customSummaryRoot = null, mountObserver = null;
  let pulseController = null, pulseRoot = null;
  let projectBookingController = null, projectBookingRoot = null;
  let calendarController = null, calendarRoot = null;
  let filesController = null, filesRoot = null;
  let incomingController = null, incomingRoot = null;
  let studioDeliverablesController = null, studioDeliverablesRoot = null;
  let workflowController = null, workflowRoot = null;
  let editorRoot = null, editorState = null, clientCreateController = null;
  let clientDirectory = new Map(), clientStatus = 'idle';
  let initialProjectFocus = remote && chicagoShots && section === 'projects' ? options.initialProjectFocus : null;
  let initialEventProjectDraft = chicagoShotsSavedJobs && section === 'projects' ? options.initialEventProjectDraft : null;
  let initialInvoiceProjectDraft = chicagoShotsSavedJobs && section === 'projects' ? options.initialInvoiceProjectDraft : null;
  let initialMailProjectDraft = chicagoShotsSavedJobs && section === 'projects' ? options.initialMailProjectDraft : null;
  let linkedProjectUnavailable = false;
  const disclosures = new Map();
  const recordControllers = new Set();
  let recordsGeneration = 0;
  let projectFinanceRoot = null, projectFinanceController = null;
  let projectCampaignsRoot = null, projectCampaignsController = null, projectActionsSuspended = false;
  let websiteSelectionFocused = false, intakeSelectionFocused = false;
  state.disposeChildren = () => { clientCreateController?.destroy(); destroyProjectFinance(); destroyProjectCampaigns(); globalThis.window?.removeEventListener?.('pf:business-switch-start', suspendProjectActions); for (const controller of recordControllers) controller.abort(); recordControllers.clear(); studioDeliverablesController?.destroy(); calendarController?.destroy(); incomingController?.destroy(); filesController?.destroy(); projectBookingController?.destroy(); workflowController?.destroy(); pulseController?.destroy(); channelController?.destroy(); websiteController?.destroy(); intakeController?.destroy(); customSummaryController?.destroy(); mountObserver?.disconnect(); globalThis.window?.removeEventListener?.('pf:business-switch-failed', restoreSummary); globalThis.window?.removeEventListener?.('pf:session-change', invalidate); globalThis.window?.removeEventListener?.('pagehide', invalidate); };
  const active = () => !state.disposed && mounted.get(root) === state && currentWs() === businessId && identity() === capturedIdentity;
  const navigate = (route) => {
    if (!active()) return;
    if (route === 'settings' && state.section === 'channels' && options.openChannelSettingsParent) return options.openChannelSettingsParent();
    return options.navigate?.(route);
  };
  function invalidate() { state.disposed = true; state.disposeChildren(); state.records = []; state.editor = null; state.gearImport = null; if (mounted.get(root) === state) { mounted.delete(root); root.replaceChildren(); } }
  async function recordRequest(path = '', method = 'GET', body, source) {
    if (!active()) throw new Error('The workspace or sign-in changed. Reopen this work.');
    const controller = new AbortController(); recordControllers.add(controller);
    try { return await request(businessId, path, method, body, controller.signal, source); }
    finally { recordControllers.delete(controller); }
  }
  const linkedClient = record => clientDirectory.get(record?.clientContactId);
  const currentRecord = (id) => state.records.find((record) => record.id === id && recordScope(record) === businessId);
  const savedJobRecord = (record, kind) => chicagoShotsSavedJobs && record?.kind === kind &&
    !record.localDraft && typeof record.id === 'string' && savedRecordIdPattern.test(record.id) &&
    Number.isSafeInteger(record.version) && record.version > 0 && recordScope(record) === businessId &&
    ['tenantId', 'businessId', 'ws'].every(key => record[key] === undefined || record[key] === businessId);
  const sourceProjectDraftCurrent = draft => active() && state.section === 'projects' &&
    state.canManage && canManageActiveOrg() && !projectActionsSuspended && draft?.isCurrent?.();
  const mailProjectDraftCurrent = draft => sourceProjectDraftCurrent(draft) &&
    isDatabaseSession() && ['owner', 'admin'].includes(activeOrgRole());
  const canCreateProjectClient = editor => active() && chicagoShotsSavedJobs && state.section === 'projects' &&
    state.canManage && canManageActiveOrg() && isDatabaseSession() && ['owner', 'admin'].includes(activeOrgRole()) &&
    !projectActionsSuspended && editor && !editor.id && editor.kind === 'project' &&
    !editor.createAttempt && !editor.invoiceProjectDraft?.clientContactId &&
    (!editor.invoiceProjectDraft || sourceProjectDraftCurrent(editor.invoiceProjectDraft)) &&
    (!editor.mailProjectDraft || mailProjectDraftCurrent(editor.mailProjectDraft));
  function deliveryProject(record) {
    if (!savedJobRecord(record, 'delivery')) return null;
    const project = currentRecord(record.projectId);
    return savedJobRecord(project, 'project') ? project : null;
  }
  const showingDeliveryQueue = () => chicagoShotsSavedJobs && state.section === 'deliverables' &&
    state.filter === deliveryQueueFilter && deliveryWindow !== null;
  const showingUnbilledWork = () => chicagoShotsSavedJobs && state.section === 'projects' && state.filter === unbilledFilter;
  const canReviewUnbilledWork = () => chicagoShotsSavedJobs && state.section === 'projects' && state.canManage && canManageActiveOrg();

  async function readUnbilledWork() {
    const payload = await recordRequest('', 'GET', undefined, unbilledEndpoint);
    if (payload.ok !== true || !Array.isArray(payload.projects) || payload.projects.length > 10_000) {
      throw new Error('Unbilled work could not be verified. Try again.');
    }
    const projects = new Map();
    for (const [position, row] of payload.projects.entries()) {
      if (typeof row?.id !== 'string' || !savedRecordIdPattern.test(row.id) ||
          !Number.isSafeInteger(row.version) || row.version < 1 || projects.has(row.id)) {
        throw new Error('Unbilled work could not be verified. Try again.');
      }
      projects.set(row.id, { version: row.version, position });
    }
    return projects;
  }

  function checkUnbilledProjects(projects, records) {
    const candidates = new Map();
    for (const record of records) {
      if (projects.has(record.id)) candidates.set(record.id, candidates.has(record.id) ? null : record);
    }
    for (const [id, { version }] of projects) {
      const project = candidates.get(id);
      if (!savedJobRecord(project, 'project') || project.version !== version ||
          typeof project.status !== 'string' || project.status.trim().toLowerCase() !== 'complete') {
        throw new Error('Projects changed while checking invoices. Refresh unbilled work.');
      }
    }
    return projects;
  }
  const deliveryRow = id => [...root.querySelectorAll('[data-job-deliverable]')].find(row => row.dataset.jobDeliverable === id);

  function dueDeliveryRecords() {
    const recordsById = new Map();
    for (const record of state.records) {
      recordsById.set(record.id, recordsById.has(record.id) ? null : record);
    }
    const savedTitle = record => typeof record.title === 'string' &&
      record.title.trim().length > 0 && record.title.trim().length <= 180;
    const search = state.search.toLowerCase();
    return state.records.filter(record => {
      if (!savedJobRecord(record, 'delivery') || recordsById.get(record.id) !== record ||
          !savedTitle(record) || typeof record.status !== 'string' || !openDeliveryStages.has(record.status.trim().toLowerCase()) ||
          !validInvoiceIssuedOn(record.due, deliveryWindow.through)) return false;
      const project = recordsById.get(record.projectId);
      if (!savedJobRecord(project, 'project') || !savedTitle(project) || typeof project.status !== 'string') return false;
      return !search || [record.title, project.title, project.customer, record.notes]
        .some(value => typeof value === 'string' && value.toLowerCase().includes(search));
    }).sort((left, right) => left.due.localeCompare(right.due) || left.id.localeCompare(right.id));
  }
  const canDraftInvoice = record => state.section === 'projects' && businessId === 'client-chicagoshots' &&
    remote && state.status === 'ready' && state.canManage && !state.busy && record?.kind === 'project' &&
    !record.localDraft && Number.isSafeInteger(record.version) && record.version > 0 && typeof options.onDraftProjectInvoice === 'function';
  const canDraftProjectQuote = record => !projectActionsSuspended && state.section === 'projects' &&
    state.status === 'ready' && state.canManage && canManageActiveOrg() && !state.busy && !state.editor &&
    savedJobRecord(record, 'project') && typeof record.clientContactId === 'string' &&
    savedRecordIdPattern.test(record.clientContactId) && typeof options.onDraftProjectQuote === 'function';
  const projectStages = profile.workflows.find(flow => flow.kind === 'project')?.stages || [];
  function canDraftProjectCalendar(record) {
    return !projectActionsSuspended && state.section === 'projects' && state.status === 'ready' &&
      state.canManage && canManageActiveOrg() && !state.busy && !state.editor && savedJobRecord(record, 'project') &&
      projectStages.includes(record.status) && record.status !== 'complete' &&
      typeof record.title === 'string' && record.title.trim().length > 0 && record.title.length <= 180 &&
      !/[\u0000-\u001f\u007f]/u.test(record.title) && typeof options.onDraftProjectCalendar === 'function';
  }
  const canReopenProject = record => chicagoShots && remote && state.section === 'projects' &&
    state.status === 'ready' && state.canManage && !state.busy && record?.kind === 'project' &&
    record.status === 'complete' && !record.localDraft && Number.isSafeInteger(record.version) && record.version > 0;
  const canReadProjectFinance = record => !projectActionsSuspended && chicagoShots && businessId === 'client-chicagoshots' &&
    state.section === 'projects' && remote && state.status === 'ready' && state.canManage && record?.kind === 'project' &&
    savedRecordIdPattern.test(record.id) && !record.localDraft && Number.isSafeInteger(record.version) && record.version > 0;
  function destroyProjectFinance() {
    projectFinanceController?.destroy();
    projectFinanceController = null;
    projectFinanceRoot = null;
  }
  function suspendProjectActions() {
    if (!chicagoShots || state.section !== 'projects') return;
    projectActionsSuspended = true;
    destroyProjectFinance();
    destroyProjectCampaigns();
    root.querySelector('[data-project-finance-slot]')?.remove();
    root.querySelector('[data-project-campaigns-slot]')?.remove();
  }
  function syncProjectFinance() {
    const record = currentRecord(state.selectedId);
    const slot = root.querySelector('[data-project-finance-slot]');
    if (!slot || !canReadProjectFinance(record)) { destroyProjectFinance(); return; }
    if (projectFinanceRoot?.dataset.projectFinance === record.id) {
      if (projectFinanceRoot !== slot) slot.replaceWith(projectFinanceRoot);
      return;
    }
    destroyProjectFinance();
    projectFinanceRoot = slot;
    const projectId = record.id;
    projectFinanceController = renderProjectFinance(slot, {
      tenant: businessId, projectId, headers: () => requestHeaders(businessId),
      isActive: () => active() && root.contains(slot) && state.selectedId === projectId && canReadProjectFinance(currentRecord(projectId)),
      onOpenInvoice: options.onOpenProjectInvoice, onOpenAccounting: options.onOpenProjectAccounting,
      onRecordExpense: options.onRecordProjectExpense,
      onSaveOwnerLabor: async ownerLabor => {
        const selected = currentRecord(projectId);
        if (!canReadProjectFinance(selected) || !state.canManage) throw new Error("Refresh this saved project before changing its owner-time estimate.");
        const metadata = { ...(selected.metadata || {}) };
        if (ownerLabor === null) metadata.ownerLabor = null;
        else metadata.ownerLabor = ownerLabor;
        const saved = await save({
          kind: "project", title: selected.title, status: selected.status,
          customer: selected.customer || "", due: selected.due || "", notes: selected.notes || "", metadata,
          ...(selected.clientContactId ? { clientContactId: selected.clientContactId } : {}),
          ...(Object.hasOwn(selected, "completedOn") ? { completedOn: selected.completedOn } : {}),
        }, projectId, selected.version);
        if (!saved) throw new Error("The project changed before the owner-time estimate could be confirmed. Refresh and retry.");
        return saved;
      },
      onExport: typeof options.onExportProjectAccounting === "function" ? exportOptions => {
        const selected = currentRecord(projectId);
        if (canReadProjectFinance(selected)) return options.onExportProjectAccounting({
          ...exportOptions, project: { id: projectId, title: selected.title },
        });
      } : undefined,
    });
  }
  function destroyProjectCampaigns() {
    projectCampaignsController?.destroy();
    projectCampaignsController = null;
    projectCampaignsRoot = null;
  }
  function syncProjectCampaigns() {
    const record = currentRecord(state.selectedId);
    const slot = root.querySelector('[data-project-campaigns-slot]');
    if (!chicagoShots) { destroyProjectCampaigns(); slot?.remove(); return; }
    if (!slot || !canReadProjectFinance(record)) { destroyProjectCampaigns(); return; }
    if (projectCampaignsRoot?.dataset.projectCampaigns === record.id) {
      if (projectCampaignsRoot !== slot) slot.replaceWith(projectCampaignsRoot);
      return;
    }
    destroyProjectCampaigns();
    projectCampaignsRoot = slot;
    const projectId = record.id;
    projectCampaignsController = renderProjectCampaigns(slot, {
      tenant: businessId, projectId, headers: () => requestHeaders(businessId),
      getTenant: currentWs, getToken: () => session.token?.() || "", getSessionId: () => ctx.session?.sessionId || "",
      getIdentity: () => JSON.stringify([currentWs(), session.token?.() || "", ctx.session?.sessionId || "", ctx.session?.userId || "", ctx.session?.orgRole || "", ctx.session?.role || ""]),
      isActive: () => active() && root.contains(slot) && state.selectedId === projectId && canReadProjectFinance(currentRecord(projectId)),
      onOpenStudio: campaignId => { if (!active() || state.selectedId !== projectId) return; if (typeof options.onOpenChicagoShotsCampaigns === 'function') options.onOpenChicagoShotsCampaigns(campaignId); else navigate('chicagoshots'); },
    });
  }
  function acceptLinkedProductionPlan(record, open = false) {
    if (!active() || (!state.canManage && !canManageLocalBusiness(ctx.session)) || !record || recordScope(record) !== businessId || record.kind !== 'project' || !record.projectRequestSource || typeof record.id !== 'string' || !Number.isSafeInteger(record.version) || record.version < 1) return;
    state.records = [record, ...state.records.filter(row => row.id !== record.id)]; state.selectedId = record.id;
    if (open) { state.canManage = true; openEditor({ record }); } else paint();
  }
  const notify = (message) => { state.notice = message; options.notify?.(profile.name, message); };
  function mountProjectBooking(slot) {
    projectBookingController?.destroy(); projectBookingRoot = slot;
    projectBookingController = renderProjectRequestDesk(slot, { getTenant: () => currentWs(), getToken: () => session.token?.() || '', getSessionId: () => ctx.session?.sessionId || '',
      getIdentity: () => JSON.stringify([ctx.session?.userId || '', ctx.session?.orgRole || '', ctx.session?.role || '']), isActive: active,
      initialSubmissionId: (options.isRequestFocusCurrent?.() ?? true) ? options.initialSubmissionId : undefined,
      onDenied: () => { if (active()) invalidate(); }, onOpenAiSettings: () => navigate('settings'),
      onPlanSaved: record => acceptLinkedProductionPlan(record), onOpenPlan: record => acceptLinkedProductionPlan(record, true),
      onOpenProject: typeof options.onOpenLinkedProject === 'function' ? record => {
        if (active() && record?.kind === 'project' && recordScope(record) === businessId) options.onOpenLinkedProject(record);
      } : undefined });
  }
  function mountWorkflows(slot) {
    workflowController?.destroy(); workflowRoot = slot;
    workflowController = renderIntakeWorkflows(slot, { getTenant: () => currentWs(), getToken: () => session.token?.() || '', getSessionId: () => ctx.session?.sessionId || '',
      getIdentity: () => JSON.stringify([session.token?.() || '', ctx.session?.sessionId || '', ctx.session?.userId || '']), isActive: active,
      onOpenIntake: openIntake, onChanged: () => { if (active()) void pulseController?.refreshWorkflows?.(); },
      showFormLink: state.section === 'channels',
      onReviewState: () => { if (active()) intakeController?.updateReview(); },
      initialWorkflowFocus: options.initialWorkflowFocus, isWorkflowFocusCurrent: () => active() && (options.isWorkflowFocusCurrent?.() ?? true) });
  }
  function openWorkflow(ref) {
    if (!active()) return false;
    for (let parent = workflowRoot?.parentElement; parent && parent !== root; parent = parent.parentElement) if (parent.tagName === 'DETAILS') { parent.open = true; if (parent.dataset.businessDisclosure) disclosures.set(parent.dataset.businessDisclosure, true); }
    if (workflowController?.active()) return workflowController.focus(ref, { isCurrent: active });
    if (options.onOpenWorkflow) return options.onOpenWorkflow(ref);
    navigate('business-overview'); return true;
  }
  function openIntake() {
    if (!active()) return;
    const slot = state.section === 'channels' && root.querySelector('[data-workspace-intake-settings]');
    if (slot) focusIntake(slot);
    else if (options.onOpenIntake) options.onOpenIntake();
    else navigate('business-channels');
  }
  function focusIntake(slot) { slot.setAttribute('role', 'region'); slot.setAttribute('aria-label', 'Hosted intake settings'); return focusBusinessConnection(slot, { isCurrent: active }); }
  function mountPulse(slot) {
    pulseController?.destroy(); pulseRoot = slot;
    pulseController = renderWorkspacePulse(slot, { getTenant: () => currentWs(), getToken: () => session.token?.() || '', getSessionId: () => ctx.session?.sessionId || '',
      getIdentity: () => JSON.stringify([session.token?.() || '', ctx.session?.sessionId || '', ctx.session?.userId || '']), isActive: active,
      workspaceName: profile.name, intentChannels: profile.channels,
      onOpenWorkflow: openWorkflow,
      onOpenConnection: provider => { if (active()) options.onOpenConnection ? options.onOpenConnection(provider) : navigate(provider === 'gmail' ? 'settings' : 'business-social'); },
      onOpenChannels: () => navigate('business-channels'), onOpenWebsite: () => { if (active()) options.onOpenWebsite ? options.onOpenWebsite() : navigate('business-channels'); }, onOpenInbox: () => navigate('comms'), onOpenAnalytics: () => navigate('analytics') });
  }
  function mountSummary(slot) {
    customSummaryController?.destroy(); customSummaryRoot = slot;
    customSummaryController = renderCustomRecordsSummary(slot, { getTenant: () => currentWs(), getToken: () => session.token?.() || '', getSessionId: () => ctx.session?.sessionId || '', workspaceName: profile.name, isActive: active, onOpenRecords: () => navigate('business-records') });
  }
  function mountWebsite(slot) {
    websiteController?.destroy();
    websiteController = renderWebsiteSourceSettings(slot, { getTenant: () => currentWs(), getToken: () => session.token?.() || '', getSessionId: () => ctx.session?.sessionId || '',
      getIdentity: () => JSON.stringify([session.token?.() || '', ctx.session?.sessionId || '', ctx.session?.userId || '']), isActive: active,
      onOpenSites: () => navigate('sites'), onOpenAnalytics: () => navigate('analytics'), onOpenInbox: () => navigate('comms') });
    if (options.initialChannelFocus === 'website' && !websiteSelectionFocused) {
      slot.setAttribute('role', 'region'); slot.setAttribute('aria-label', 'Website setup');
      websiteSelectionFocused = focusBusinessConnection(slot, { isCurrent: () => active() && (options.isConnectionFocusCurrent?.() ?? true) });
    }
  }
  function mountIntake(slot) {
    intakeController?.destroy();
    intakeController = renderWorkspaceIntakeSettings(slot, {
      getTenant: () => currentWs(), getToken: () => session.token?.() || '', getSessionId: () => ctx.session?.sessionId || '',
      getReviewState: formId => workflowController?.reviewState?.(formId),
      onReviewRefresh: () => { if (active()) void workflowController?.refresh({ afterCurrent: true }); },
      onOpenReview: () => { if (active()) { void workflowController?.refresh(); openWorkflow(); } },
    });
    if (options.initialChannelFocus === 'intake' && !intakeSelectionFocused && (options.isConnectionFocusCurrent?.() ?? true)) intakeSelectionFocused = focusIntake(slot);
  }
  function mountChannels(slot) {
    channelController?.destroy();
    channelController = renderChannelReadiness(slot, { getTenant: () => currentWs(), getToken: () => session.token?.() || '', getSessionId: () => ctx.session?.sessionId || '',
      getIdentity: () => JSON.stringify([session.token?.() || '', ctx.session?.sessionId || '', ctx.session?.userId || '']), isActive: active, intentChannels: profile.channels,
      onOpenConnection: provider => { if (!active()) return; if (options.onOpenConnection) options.onOpenConnection(provider); else navigate(provider === 'gmail' ? 'settings' : 'business-social'); }, onOpenInbox: () => navigate('comms'), onOpenAnalytics: () => navigate('analytics') });
  }
  function restoreSummary() {
    queueMicrotask(() => {
      if (!active()) return;
      if (projectActionsSuspended) { projectActionsSuspended = false; paint(); }
      const bookingSlot = root.querySelector('[data-project-booking-mount]');
      if (bookingSlot && !bookingSlot.querySelector('[data-project-request-desk]')) mountProjectBooking(bookingSlot);
      const workflowSlot = root.querySelector('[data-intake-workflows-mount]');
      if (workflowSlot && !workflowSlot.querySelector('[data-intake-workflows]')) mountWorkflows(workflowSlot);
      const dailySlot = root.querySelector('[data-workspace-pulse-mount]');
      if (dailySlot && !dailySlot.querySelector('[data-workspace-pulse]')) mountPulse(dailySlot);
      const channelSlot = root.querySelector('[data-channel-readiness-mount]');
      if (channelSlot && !channelSlot.querySelector('[data-channel-readiness]')) mountChannels(channelSlot);
      const intakeSlot = root.querySelector('[data-workspace-intake-settings]');
      if (intakeSlot && !intakeSlot.querySelector('[data-intake-settings],[data-intake-create],[role=alert]')) mountIntake(intakeSlot);
      const websiteSlot = root.querySelector('[data-website-source-mount]');
      if (websiteSlot && !websiteSlot.querySelector('[data-website-source-settings]')) mountWebsite(websiteSlot);
      const slot = root.querySelector('[data-custom-records-summary]');
      if (slot && !slot.querySelector('[data-custom-record-summary]')) mountSummary(slot);
    });
  }

  async function refresh({ refreshSummary = true } = {}) {
    if (!remote || !active()) return;
    if (requestDeskOnly) return projectBookingController?.refresh();
    if (usesGoogleCalendar(state.section)) return calendarController?.refresh();
    if (state.section === "assets") return filesController?.refresh();
    if (state.section === "channels") return Promise.all([channelController?.refresh(), websiteController?.refresh(), intakeController?.refresh()]);
    const generation = ++recordsGeneration;
    const current = () => active() && recordsGeneration === generation;
    state.status = "loading"; state.error = ""; paint();
    try {
      const payload = await recordRequest();
      if (!current()) return;
      if (!Array.isArray(payload?.records)) throw new Error('Saved workspace records could not be verified. Try again.');
      const records = payload.records;
      if (records.some((record) => recordScope(record) !== businessId)) throw new Error("A response did not match this business. Nothing from that response was loaded.");
      const wasManager = state.canManage;
      state.canManage = payload.canManage === true;
      if (wasManager && !state.canManage) { projectBookingController?.destroy(); workflowController?.destroy(); pulseController?.destroy(); customSummaryController?.destroy(); }
      if (!state.canManage) { state.editor = null; state.gearImport = null; }
      state.unbilledProjects = new Map();
      if (showingUnbilledWork()) {
        const projects = canReviewUnbilledWork() ? await readUnbilledWork() : null;
        if (!current()) return;
        if (showingUnbilledWork()) {
          if (projects && canReviewUnbilledWork()) state.unbilledProjects = checkUnbilledProjects(projects, records);
          else state.filter = 'all';
        }
      }
      state.records = records; state.status = 'ready';
    } catch (error) {
      if (!current()) return;
      if ([401,403].includes(error.status)) { invalidate(); if (root.isConnected) { const warning=root.ownerDocument.createElement('p'); warning.className='business-alert'; warning.setAttribute('role','alert'); warning.textContent='Current workspace access is required. Reopen this workspace after checking access.'; root.replaceChildren(warning); } return; }
      state.records = []; state.status = "error"; state.error = error.message || "Workspace records could not load.";
    }
    const project = state.status === 'ready' ? initialProjectFocus : null;
    if (project) initialProjectFocus = null;
    const focusedProject = project?.isCurrent() && selectSavedProject(project);
    const draft = state.status === 'ready' ? initialEventProjectDraft : null;
    if (draft) initialEventProjectDraft = null;
    const invoiceDraft = state.status === 'ready' ? initialInvoiceProjectDraft : null;
    if (invoiceDraft) initialInvoiceProjectDraft = null;
    const mailDraft = state.status === 'ready' ? initialMailProjectDraft : null;
    if (mailDraft) initialMailProjectDraft = null;
    if (sourceProjectDraftCurrent(invoiceDraft) && typeof invoiceDraft.invoiceNumber === 'string' &&
        invoiceDraft.invoiceNumber.trim() && typeof invoiceDraft.billedName === 'string' &&
        (invoiceDraft.clientContactId === null || savedRecordIdPattern.test(invoiceDraft.clientContactId)) &&
        typeof invoiceDraft.onSaved === 'function' && typeof invoiceDraft.onCancel === 'function' &&
        !openedInvoiceProjectDrafts.has(invoiceDraft)) {
      openedInvoiceProjectDrafts.add(invoiceDraft);
      openEditor({ kind: 'project', status: 'complete', invoiceProjectDraft: invoiceDraft });
    } else if (state.canManage && canManageActiveOrg() && draft?.isCurrent?.() &&
        typeof draft.title === 'string' && draft.title.trim() && draft.title.length <= 180 &&
        !/[\u0000-\u001f\u007f]/u.test(draft.title) &&
        (draft.day === '' || validInvoiceIssuedOn(draft.day, '9999-12-31')) &&
        !openedEventProjectDrafts.has(draft)) {
      openedEventProjectDrafts.add(draft);
      openEditor({ kind: 'project', eventProjectDraft: draft });
    } else if (mailProjectDraftCurrent(mailDraft) && !openedMailProjectDrafts.has(mailDraft)) {
      openedMailProjectDrafts.add(mailDraft);
      openEditor({ kind: 'project', mailProjectDraft: mailDraft });
    } else paint();
    if (focusedProject) {
      const detail = project.focusDelivery ? deliveryRow(project.deliveryId) : root.querySelector('[data-business-record-detail] h2');
      focusBusinessConnection(detail, { isCurrent: () => active() && project.isCurrent() && state.selectedId === focusedProject });
    }
    if (refreshSummary) { void customSummaryController?.refresh(); void pulseController?.refresh(); void projectBookingController?.refresh(); }
  }

  async function save(item, existingId = "", expectedVersion) {
    if (!active()) throw new Error("The active business changed. Reopen this work in its own workspace.");
    if (!state.canManage) throw new Error("Your role can view this workspace. Ask a business administrator to make changes.");
    const validation = validateBusinessWorkItem(profile, item);
    if (validation) throw new Error(validation);
    const previous = currentRecord(existingId);
    if (existingId && !previous) throw new Error("This record is not in the active business.");
    const reopeningProject = state.editor?.reopenForReview && state.editor.id === existingId;
    let saved;
    if (remote) {
      const readRecord = expectedVersion === undefined ? previous : { version: expectedVersion };
      const payload = await recordRequest(existingId ? `/${encodeURIComponent(existingId)}` : "", existingId ? "PATCH" : "POST", existingId ? businessRecordPatch(item, readRecord) : item);
      if (!active()) return;
      saved = payload.record;
      if (!saved || recordScope(saved) !== businessId || ['businessId', 'tenantId', 'ws'].some(key => saved[key] !== undefined && saved[key] !== businessId) || typeof saved.id !== 'string' || !saved.id || existingId && saved.id !== existingId || !Number.isSafeInteger(saved.version) || saved.version < 1 || saved.kind !== item.kind || typeof saved.title !== 'string' || saved.title !== item.title) throw new Error("The saved record did not match the active business.");
      if (chicagoShots && item.kind === 'project') {
        const completedOn = Object.hasOwn(item, 'completedOn') ? item.completedOn : previous?.completedOn;
        const clientContactId = Object.hasOwn(item, 'clientContactId') ? item.clientContactId : previous?.clientContactId;
        if (saved.status !== item.status || (saved.completedOn ?? null) !== (completedOn ?? null) ||
          (saved.clientContactId ?? null) !== (clientContactId ?? null) ||
          (item.requestId && (saved.due !== item.due || saved.customer !== item.customer || saved.notes !== item.notes))) {
          throw new Error("The saved job did not match the changes. Refresh the worklist before saving again.");
        }
        const newer = item.requestId && currentRecord(saved.id);
        if (newer?.version > saved.version) saved = newer;
      }
      if (chicagoShotsSavedJobs && item.kind === 'delivery' && (item.projectId || previous?.projectId)) {
        const projectId = item.projectId || previous.projectId;
        const deliveredOn = Object.hasOwn(item, 'deliveredOn') ? item.deliveredOn : previous?.deliveredOn;
        if (!savedJobRecord(saved, 'delivery') || saved.status !== item.status || saved.projectId !== projectId ||
            (saved.deliveredOn ?? null) !== (deliveredOn ?? null)) {
          throw new Error('The saved deliverable could not be confirmed. Check the saved record before starting another.');
        }
        const newer = item.requestId && currentRecord(saved.id);
        if (newer?.version > saved.version) {
          if (newer.projectId !== projectId) throw new Error('The saved deliverable now belongs to another project. Refresh to check it.');
          saved = newer;
        }
      }
    } else {
      const now = new Date().toISOString();
      saved = { ...item, id: existingId || uid("business-work"), ws: businessId, businessId, createdAt: currentRecord(existingId)?.createdAt || now, updatedAt: now, localDraft: true };
      store.state.businessWorkItems = [saved, ...(store.state.businessWorkItems || []).filter((record) => !(record.id === saved.id && record.ws === businessId))];
      pushActivity(profile.name, `${existingId ? "Updated" : "Created"} ${saved.title}.`, businessId);
      store.save();
    }
    if (!active()) return;
    state.records = [saved, ...state.records.filter((record) => record.id !== saved.id)];
    state.savedReceipt = Object.freeze({ id: saved.id, title: saved.title, version: saved.version || null, kind: saved.kind, businessId, source: remote ? 'server' : 'local', identity: capturedIdentity });
    if (state.section === "gear" && saved.kind === "gear") {
      state.selectedId = saved.id;
      let records = gearMatches(gearRecords(), state);
      if (!records.some(record => record.id === saved.id)) {
        state.search = ""; state.filter = "all"; state.gearCategory = "all";
        records = gearMatches(gearRecords(), state);
      }
      state.page = gearPageFor(records, saved.id);
    } else if (enterprise) {
      const parent = state.section === 'projects' ? deliveryProject(saved) : null;
      state.selectedId = parent?.id || saved.id;
      if (!existingId && !parent) { state.search = ''; state.filter = 'all'; state.type = 'all'; state.focus = 'all'; }
      if (reopeningProject && state.filter === 'complete') state.filter = 'review';
      let index = visibleRecords().findIndex(record => record.id === state.selectedId);
      if (reopeningProject && index < 0) {
        state.search = ''; state.filter = 'review'; state.type = 'all'; state.focus = 'all';
        index = visibleRecords().findIndex(record => record.id === saved.id);
      }
      if (index >= 0) state.page = Math.floor(index / 20) + 1;
    }
    state.editor = null;
    notify(reopeningProject ? "Project reopened for review." : `${existingId ? "Updated" : "Saved"} in ${profile.name}${remote ? "." : " as a local draft."}`);
    if (showingUnbilledWork()) void refresh({ refreshSummary: false });
    return saved;
  }

  async function returnSavedJobToInvoice(draft, saved, expected) {
    await refresh({ refreshSummary: false });
    const matches = state.status === 'ready' ? state.records.filter(row => row.id === saved.id) : [];
    const persisted = matches.length === 1 ? matches[0] : null;
    if (sourceProjectDraftCurrent(draft) && savedJobRecord(persisted, 'project') &&
        persisted.version >= saved.version && persisted.title === expected.title &&
        persisted.status === 'complete' && persisted.completedOn === expected.completedOn &&
        (persisted.clientContactId ?? null) === (expected.clientContactId ?? null)) {
      try {
        if (await draft.onSaved(persisted)) return;
      } catch { /* The saved job remains available in Projects. */ }
    }
    if (active()) state.error = 'The completed job was saved. Open the invoice in Accounting to link it to this job.';
  }

  async function loadProjectClients() {
    if (!active() || !remote || !chicagoShots || clientStatus === 'loading') return;
    const controller = new AbortController();
    recordControllers.add(controller);
    clientStatus = 'loading';
    const addClient = root.querySelector('[data-job-client-add]');
    if (addClient) addClient.disabled = true;
    try {
      const response = await fetch(`/orgs/${encodeURIComponent(businessId)}/crm`, {
        headers: requestHeaders(businessId),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
      });
      if (!response.ok) throw new Error('Could not load CRM clients');
      const payload = await response.json();
      if (!active()) return;
      if (payload.ok !== true || !Array.isArray(payload.contacts)) throw new Error('CRM clients unavailable');
      clientDirectory = new Map(payload.contacts
        .filter(contact => contact?.ws === businessId && typeof contact.id === 'string' && typeof contact.name === 'string' && contact.name.trim())
        .map(contact => [contact.id, {
          name: contact.name,
          company: contact.organization || contact.company || '',
          email: typeof contact.email === 'string' ? contact.email : '',
        }]));
      clientStatus = 'ready';
    } catch {
      if (!active()) return;
      clientStatus = 'unavailable';
    } finally {
      recordControllers.delete(controller);
    }
    if (active()) paint();
  }

  function paintClientPicker(picker) {
    const pinnedId = state.editor?.invoiceProjectDraft?.clientContactId;
    if (pinnedId) {
      const form = picker.form;
      const retry = form?.querySelector('[data-invoice-project-client-retry]');
      const submit = form?.querySelector('[type="submit"]');
      const contact = clientStatus === 'ready' ? clientDirectory.get(pinnedId) : null;
      const checking = clientStatus === 'idle' || clientStatus === 'loading';
      const label = contact ? [contact.name, contact.company].filter(Boolean).join(' · ')
        : checking ? 'Checking the invoice’s CRM contact…' : 'The invoice’s CRM contact is unavailable.';
      picker.innerHTML = `<option value="${esc(pinnedId)}">${esc(label)}</option>`;
      picker.disabled = true;
      if (retry) retry.hidden = checking || Boolean(contact);
      if (submit) submit.disabled = state.busy || !contact;
      return;
    }
    const linkedId = picker.value || state.editor?.clientContactId || '';
    const changed = picker.dataset.changed === 'true';
    const selectedId = changed ? picker.value : linkedId;
    const contacts = [...clientDirectory].sort(([, a], [, b]) => a.company.localeCompare(b.company) || a.name.localeCompare(b.name));
    const label = contact => [contact.name, contact.company, state.editor?.invoiceProjectDraft ? contact.email : '']
      .filter(Boolean).join(' · ');
    const placeholder = clientStatus === 'loading' ? 'Loading CRM clients…' : clientStatus === 'unavailable' ? 'CRM clients unavailable' : contacts.length ? 'No linked CRM contact' : 'No saved CRM contacts';
    picker.innerHTML = `<option value="">${esc(placeholder)}</option>${selectedId && !clientDirectory.has(selectedId) ? `<option value="${esc(selectedId)}">Previously linked contact</option>` : ''}${contacts.map(([id, contact]) => `<option value="${esc(id)}">${esc(label(contact))}</option>`).join('')}`;
    picker.value = selectedId;
    picker.disabled = clientStatus !== 'ready';
  }

  function openEditor({ kind, template, record, status, deliveryJob, recordPastDelivery, eventProjectDraft, invoiceProjectDraft, mailProjectDraft } = {}) {
    if (!active() || !state.canManage || state.busy || state.editor?.clientCreationLocked ||
        ((state.editor?.invoiceProjectDraft || state.editor?.mailProjectDraft) && state.editor.createAttempt)) return;
    state.notice = "";
    if (!record) state.savedReceipt = null;
    state.editor = record ? { ...record, metadata: { ...record.metadata } } : {
      kind: kind || template?.kind || sectionKinds(state.section, profile)[0], title: template?.title || "", status: "draft", customer: "", due: "", notes: template?.notes || "",
      metadata: { templateId: template?.id || "", checklist: template?.checklist || [], channel: "", ...(state.section === "gear" && state.gearCategory !== "all" ? { gearCategory: state.gearCategory } : {}), ...(profile.id === "occasionally-odd" ? { quantity: 1 } : {}), ...(template?.id === "special-freebie" ? { isFreebie: true } : {}) },
    };
    if (deliveryJob) state.editor.deliveryJobId = deliveryJob.id;
    if (recordPastDelivery) state.editor.recordPastDelivery = true;
    if (eventProjectDraft) {
      state.editor.title = eventProjectDraft.title;
      state.editor.due = eventProjectDraft.day;
      if (validCalendarEventReference(eventProjectDraft.googleCalendarEvent)) {
        state.editor.metadata.googleCalendarEvents = [eventProjectDraft.googleCalendarEvent];
      }
      state.editor.eventProjectDraft = eventProjectDraft;
    }
    if (invoiceProjectDraft) state.editor.invoiceProjectDraft = invoiceProjectDraft;
    if (mailProjectDraft) {
      state.editor.mailProjectDraft = mailProjectDraft;
      state.editor.title = mailProjectDraft.title;
      const receivedDate = mailDateFormat.format(new Date(mailProjectDraft.occurredAt));
      const source = `Gmail source: “${mailProjectDraft.subject}” · received ${receivedDate}.`;
      state.editor.notes = [source, mailProjectDraft.excerpt.trim()].filter(Boolean).join('\n\n');
    }
    if (status) {
      state.editor.status = status;
      state.editor.recordCompletion = state.editor.kind === 'project' && status === 'complete' && record?.status !== 'complete';
      state.editor.reopenForReview = state.editor.kind === 'project' && status === 'review' && record?.status === 'complete';
    }
    state.error = ""; paint();
    const recordDelivery = state.editor.kind === 'delivery' && (deliveryJob || record?.projectId) && status === 'complete';
    const field = recordDelivery ? 'deliveredOn' : record && state.editor.recordCompletion ? "completedOn" : "title";
    root.querySelector(`[data-business-editor] input[name="${field}"]`)?.focus();
    if (chicagoShots && remote && clientStatus !== 'ready' && state.editor.kind === 'project') void loadProjectClients();
  }

  function matchesFocus(record) {
    if (state.focus === "all") return true;
    if (["project", "automation", "shoot", "order"].includes(state.focus)) return workPriority(record).open && record.kind === state.focus;
    if (state.focus === "editing") return record.status === "editing";
    if (state.focus === "production") return ["production", "quality-check"].includes(record.status);
    return workPriority(record)[state.focus];
  }
  function visibleRecords() {
    if (showingDeliveryQueue()) return dueDeliveryRecords();
    const unbilledWork = showingUnbilledWork();
    const kinds = sectionKinds(state.section, profile);
    return state.records.filter((record) => recordScope(record) === businessId && kinds.includes(record.kind))
      .filter((record) => state.section !== "overview" || (!['complete', 'retired'].includes(record.status) && record.kind !== 'gear'))
      .filter((record) => unbilledWork ? state.unbilledProjects.has(record.id) && state.unbilledProjects.get(record.id).version === record.version
        : state.filter === "all" || (state.filter === "open" ? !["complete", "ready"].includes(record.status) : record.status === state.filter))
      .filter((record) => state.type === "all" || record.kind === state.type)
      .filter((record) => state.section !== "overview" || matchesFocus(record))
      .filter((record) => `${record.title} ${record.customer || ""} ${linkedClient(record)?.name || ""} ${linkedClient(record)?.company || ""} ${deliveryProject(record)?.title || ""} ${record.notes || ""}`.toLowerCase().includes(state.search.toLowerCase()))
      .sort((a, b) => {
        if (unbilledWork) return state.unbilledProjects.get(a.id).position - state.unbilledProjects.get(b.id).position;
        if (state.section !== "overview" && !enterprise) return 0;
        if (chicagoShots && state.filter === 'complete') return (b.completedOn || '').localeCompare(a.completedOn || '') || compareWorkPriority(a, b);
        return compareWorkPriority(a, b);
      });
  }

  function selectSavedProject({ recordId, contactId = null, requestSubmissionId, deliveryId, deliveredOn, returnToProject }) {
    const record = currentRecord(recordId);
    const delivery = deliveryId === undefined ? null : currentRecord(deliveryId);
    const verifiedDelivery = deliveredOn === undefined || (
      validInvoiceIssuedOn(deliveredOn) && typeof delivery?.status === 'string' &&
      delivery.status.trim().toLowerCase() === 'complete' &&
      delivery.deliveredOn === deliveredOn
    );
    if (state.section !== 'projects' || record?.kind !== 'project' || record.localDraft ||
        (contactId !== null && record.clientContactId !== contactId) ||
        (returnToProject && state.records.filter(row => row.id === recordId).length !== 1) ||
        (requestSubmissionId !== undefined && record.projectRequestSource?.submissionId !== requestSubmissionId) ||
        (deliveryId !== undefined && (!verifiedDelivery || deliveryProject(delivery)?.id !== recordId ||
          state.records.filter(row => row.id === deliveryId).length !== 1 ||
          state.records.filter(row => row.id === recordId).length !== 1)) ||
        !Number.isSafeInteger(record.version) || record.version < 1 ||
        ['tenantId', 'businessId', 'ws'].some(key => record[key] !== undefined && record[key] !== businessId)) {
      linkedProjectUnavailable = returnToProject || requestSubmissionId !== undefined || deliveryId !== undefined;
      if (returnToProject) state.notice = 'The original project is unavailable.';
      else if (deliveryId !== undefined) state.notice = 'The project linked to this deliverable could not be verified.';
      else if (linkedProjectUnavailable) state.notice = "The project linked to this request could not be verified.";
      else state.notice = contactId === null ? "This saved project is unavailable." : "This project is no longer linked to the selected client or is unavailable.";
      return '';
    }
    if (showingUnbilledWork() && !state.unbilledProjects.has(recordId)) {
      state.notice = 'This project is no longer in unbilled work.';
      return '';
    }
    Object.assign(state, { search: '', filter: showingUnbilledWork() ? unbilledFilter : 'all', type: 'all' });
    const index = visibleRecords().findIndex(row => row.id === recordId);
    if (index < 0) return '';
    state.selectedId = recordId;
    state.page = Math.floor(index / enterpriseWorkPageSize) + 1;
    return recordId;
  }

  function metric(label, value, detail, focus) {
    return `<button type="button" class="business-metric" data-business-focus="${focus}" aria-pressed="${state.focus === focus}" ${state.status !== "ready" ? "disabled" : ""}><span>${esc(label)}</span><strong>${state.status === "ready" ? esc(value) : "—"}</strong><small>${esc(detail)} →</small></button>`;
  }

  function metrics() {
    const records = state.records.filter((record) => record.kind !== "gear");
    const open = records.filter((record) => workPriority(record).open);
    const review = open.filter((record) => workPriority(record).review);
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const overdue = open.filter((record) => workPriority(record, today).overdue);
    const metrics = profile.id === "occasionally-odd"
      ? [["Open orders", open.filter((record) => record.kind === "order").length, "Not completed"], ["In production", records.filter((record) => ["production", "quality-check"].includes(record.status)).length, "Production and quality checks"], ["Needs review", review.length, "Waiting for review"], ["Overdue", overdue.length, "Past their target date"]]
      : profile.id === "client-chicagoshots"
        ? [["Open shoots", open.filter((record) => record.kind === "shoot").length, "Shoot plans not completed"], ["In editing", records.filter((record) => record.status === "editing").length, "Edits and projects"], ["Needs review", review.length, "Waiting for feedback"], ["Overdue", overdue.length, "Past their target date"]]
        : profile.id === 'hot-flash-docs' || profile.id === 'gridiron-queens'
          ? [[profile.id === 'hot-flash-docs' ? 'Open episodes' : 'Coverage projects', open.filter(record => record.kind === 'project').length, 'Not completed'], ['In editing', open.filter(record => record.status === 'editing').length, 'Current editing stage'], ['Needs review', review.length, 'Waiting for review'], ['Overdue', overdue.length, 'Past their target date']]
          : [["Active projects", open.filter((record) => record.kind === "project").length, "Not completed"], ["Automation plans", open.filter((record) => record.kind === "automation").length, "Saved plans"], ["Needs review", review.length, "Waiting for review"], ["Overdue", overdue.length, "Past their target date"]];
    return `<div class="business-metrics">${metrics.map((values, index) => metric(...values, index === 2 ? "review" : index === 3 ? "overdue" : profile.id === "client-chicagoshots" ? index === 0 ? "shoot" : "editing" : profile.id === "occasionally-odd" ? index === 0 ? "order" : "production" : index === 0 ? "project" : enterprise ? "editing" : "automation")).join("")}</div>`;
  }

  function originalProjectRequest(record) {
    const submissionId = record?.projectRequestSource?.submissionId;
    if (chicagoShots && state.section === 'projects' && state.status === 'ready' && state.canManage &&
        record?.kind === 'project' && !record.localDraft && typeof options.onOpenProjectRequest === 'function' &&
        typeof submissionId === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(submissionId)) return submissionId;
  }

  async function draftProjectCalendar(button) {
    const record = currentRecord(button.dataset.draftProjectCalendar);
    const current = () => active() && button.isConnected && state.selectedId === record?.id &&
      currentRecord(record?.id) === record && canDraftProjectCalendar(record);
    if (button.disabled || !current()) return;

    const status = button.closest('[data-business-record-detail]').querySelector('[data-project-calendar-status]');
    button.disabled = true;
    status.hidden = false;
    status.textContent = 'Checking saved project…';
    try {
      const payload = await recordRequest();
      if (!current()) return;
      if (payload.ok !== true || !Array.isArray(payload.records)) throw new Error('Saved project source unavailable.');
      if (payload.canManage !== true) {
        status.textContent = 'ChicagoShots owner or admin access is required to draft a calendar event.';
        return;
      }
      const matches = payload.records.filter(row => row?.id === record.id);
      const fresh = matches[0];
      if (matches.length !== 1 || !canDraftProjectCalendar(fresh) ||
          fresh.version !== record.version || fresh.status !== record.status ||
          fresh.title !== record.title || fresh.due !== record.due) {
        status.textContent = 'The saved project changed. Refresh the worklist and review it before drafting a calendar event.';
        return;
      }
      const day = validInvoiceIssuedOn(fresh.due, '9999-12-31') && fresh.due >= invoiceIssuanceToday() ? fresh.due : '';
      if (options.onDraftProjectCalendar({ projectId: fresh.id, expectedVersion: fresh.version, title: fresh.title, day }) === false) {
        status.textContent = 'Calendar could not open. Try again from this project.';
      } else {
        status.hidden = true;
      }
    } catch (error) {
      if (current()) {
        status.textContent = [401, 403].includes(error?.status)
          ? 'Current workspace access is required to draft a calendar event.'
          : 'The saved project could not be checked. Try again.';
      }
    } finally {
      if (current()) button.disabled = false;
    }
  }

  async function draftProjectQuote(button) {
    const record = currentRecord(button.dataset.draftProjectQuote);
    const current = () => active() && button.isConnected && state.selectedId === record?.id &&
      currentRecord(record?.id) === record && canDraftProjectQuote(record);
    if (button.disabled || !current()) return;
    const status = button.parentElement.querySelector('[data-project-quote-status]');
    button.disabled = true;
    status.hidden = false;
    status.textContent = 'Checking saved project…';
    try {
      const payload = await recordRequest();
      if (!current()) return;
      if (payload.ok !== true || !Array.isArray(payload.records)) throw new Error('Saved project source unavailable.');
      if (payload.canManage !== true) {
        status.textContent = 'Current workspace access is required to draft a quote.';
        return;
      }
      const matches = payload.records.filter(row => row?.id === record.id);
      const fresh = matches[0];
      if (matches.length !== 1 || !canDraftProjectQuote(fresh) ||
          fresh.version !== record.version || fresh.clientContactId !== record.clientContactId) {
        status.textContent = 'The saved project or its client changed. Refresh the worklist before drafting a quote.';
        return;
      }
      if (options.onDraftProjectQuote(fresh.id, { unbilledWork: showingUnbilledWork() }) === false) {
        status.textContent = 'Quotes could not open. Try again from this project.';
      } else {
        status.hidden = true;
      }
    } catch (error) {
      if (current()) {
        status.textContent = [401, 403].includes(error?.status)
          ? 'Current workspace access is required to draft a quote.'
          : 'The saved project could not be checked. Try again.';
      }
    } finally {
      if (current()) button.disabled = false;
    }
  }

  async function draftProjectInvoice(button) {
    const record = currentRecord(button.dataset.draftProjectInvoice);
    const current = () => active() && button.isConnected && record?.id === state.selectedId &&
      currentRecord(record.id) === record && canDraftInvoice(record);
    if (button.disabled || !current()) return;
    if (!showingUnbilledWork()) {
      options.onDraftProjectInvoice(record.id);
      return;
    }
    button.disabled = true;
    try {
      const projects = await readUnbilledWork();
      if (!current() || !showingUnbilledWork() || !canReviewUnbilledWork()) return;
      const verified = projects.get(record.id);
      if (!verified || verified.version !== record.version) {
        state.notice = verified ? 'The saved project changed. Review the current project before drafting an invoice.'
          : 'This project is no longer in unbilled work.';
        await refresh({ refreshSummary: false });
        if (active()) root.querySelector('[data-business-filter]')?.focus({ preventScroll: true });
        return;
      }
      options.onDraftProjectInvoice(record.id, { unbilledWork: true });
    } catch (error) {
      if (!current()) return;
      if ([401, 403].includes(error.status)) {
        await refresh({ refreshSummary: false });
        return;
      }
      state.notice = 'Unbilled work could not be verified. Try again.';
      paint();
      root.querySelector('[data-draft-project-invoice]')?.focus({ preventScroll: true });
    } finally {
      if (current()) button.disabled = false;
    }
  }

  const savedDeliverables = projectId => state.records.filter(record => record.projectId === projectId && savedJobRecord(record, 'delivery'));
  function canRecordPastDelivery(project, rows = savedDeliverables(project?.id)) {
    return state.section === 'projects' && state.status === 'ready' && !projectActionsSuspended &&
      state.canManage && canManageActiveOrg() && project?.id === state.selectedId && savedJobRecord(project, 'project') &&
      project.status === 'complete' && rows.length === 0;
  }

  function jobDeliverables(project) {
    if (state.section !== 'projects' || !savedJobRecord(project, 'project')) return '';
    const rows = savedDeliverables(project.id).sort(compareWorkPriority);
    const add = `<button type="button" class="business-button" data-job-deliverable-add="${esc(project.id)}"${state.busy ? ' disabled' : ''}>Add deliverable</button>`;
    const recordPast = canRecordPastDelivery(project, rows)
      ? `<button type="button" class="business-button business-button-primary" data-job-deliverable-record-past="${esc(project.id)}"${state.busy ? ' disabled' : ''}>Record past delivery</button>` : '';
    return `<section class="business-job-deliverables" data-job-deliverables aria-label="Project deliverables">
      <header><h3>Deliverables</h3>${state.canManage ? recordPast + add : ''}</header>
      ${rows.length ? `<ul>${rows.map(row => `<li data-job-deliverable="${esc(row.id)}">
        <div class="business-job-deliverable-heading">
          ${state.canManage ? `<button type="button" class="business-text-button" data-job-deliverable-open="${esc(row.id)}"${state.busy ? ' disabled' : ''}>${esc(row.title)}</button>` : `<strong>${esc(row.title)}</strong>`}
          <span class="business-stage stage-${esc(row.status)}">${esc(deliveryStatusLabel(row.status))}</span>
        </div>
        <dl><dt>Target date</dt><dd>${deliveryTargetMarkup(row.due)}</dd><dt>${row.status !== 'complete' && row.deliveredOn ? 'Last delivery recorded' : 'Delivery recorded'}</dt><dd>${completedDateMarkup(row.deliveredOn)}</dd></dl>
        ${state.canManage && row.status !== 'complete' ? `<button type="button" class="business-button" data-job-deliverable-record-date="${esc(row.id)}"${state.busy ? ' disabled' : ''}>Record delivery</button>` : ''}
      </li>`).join('')}</ul>` : '<p class="business-muted">No deliverables yet.</p>'}
    </section>`;
  }

  function recordDetail(record) {
    if (!record) return '<aside class="business-record-detail"><h3>Record details</h3><p>Select a work item to inspect its brief and current stage.</p></aside>';
    const flow = profile.workflows.find(item => item.kind === record.kind), next = flow?.stages[flow.stages.indexOf(record.status) + 1], blocked = next ? validateBusinessWorkItem(profile, record, next) : '';
    const contact = linkedClient(record);
    const checklist = Array.isArray(record.metadata?.checklist) ? record.metadata.checklist.filter(step => typeof step === 'string').slice(0, 80) : [];
    const completed = chicagoShots && record.kind === 'project'
      ? (record.status === 'complete' || record.completedOn
        ? `<dt>${record.status === 'complete' ? "Completed on" : "Last completed"}</dt><dd>${completedDateMarkup(record.completedOn)}</dd>` : "")
      : record.completedOn ? `<dt>Completed on</dt><dd>${esc(dateLabel(record.completedOn))}</dd>` : "";
    const reopen = canReopenProject(record)
      ? `<button class="business-button" type="button" data-reopen-project="${esc(record.id)}">Reopen for review</button>` : "";
    const originalRequest = originalProjectRequest(record)
      ? '<button class="business-button" type="button" data-open-original-project-request>Open original request</button>' : "";
    const quoteDraft = canDraftProjectQuote(record)
      ? '<button class="business-button" type="button" data-draft-project-quote="' + esc(record.id) + '">Draft quote</button>' +
        '<p class="business-muted" data-project-quote-status role="status" hidden></p>' : "";
    const calendarDraft = canDraftProjectCalendar(record)
      ? `<button class="business-button" type="button" data-draft-project-calendar="${esc(record.id)}">Draft Calendar event</button>
        <p class="business-muted" data-project-calendar-status role="status" hidden></p>` : "";
    const linkedDelivery = savedJobRecord(record, 'delivery') && record.projectId;
    const project = linkedDelivery ? deliveryProject(record) : null;
    const related = linkedDelivery ? `<dt>Project</dt><dd>${project ? esc(project.title) : 'Saved project unavailable'}</dd>
      <dt>${record.status !== 'complete' && record.deliveredOn ? 'Last delivery recorded' : 'Delivery recorded'}</dt><dd>${completedDateMarkup(record.deliveredOn)}</dd>` : '';
    const openProject = project && state.section === 'deliverables' && typeof options.onOpenDeliveryProject === 'function'
      ? `<button class="business-button" type="button" data-open-delivery-project="${esc(record.id)}">Open project</button>` : '';
    const openClient = contact && savedJobRecord(record, 'project') && typeof options.onOpenProjectClient === 'function'
      ? `<button class="business-button" type="button" data-open-project-client="${esc(record.clientContactId)}">Open client history</button>` : '';
    const googleCalendarEvents = record.kind === 'project' && Array.isArray(record.metadata?.googleCalendarEvents)
      ? record.metadata.googleCalendarEvents.filter(validCalendarEventReference) : [];
    const googleCalendarLinks = googleCalendarEvents.length
      ? `<section class="business-linked-calendar" aria-label="Linked Google Calendar events"><h3>Google Calendar</h3>${googleCalendarEvents.map(event => `<p>${esc(event.title)}${event.htmlLink ? ` · <a href="${esc(event.htmlLink)}" target="_blank" rel="noopener noreferrer">Open event</a>` : ''}</p>`).join('')}</section>` : '';
    return `<aside class="business-record-detail" aria-label="Selected work details" data-business-record-detail="${esc(record.id)}"><header><p class="business-eyebrow">${esc(flow?.label || titleCase(record.kind))}</p><h2>${esc(record.title)}</h2></header><ol class="business-record-path" aria-label="Workflow stages">${(flow?.stages || []).map(stage => `<li${stage === record.status ? ' aria-current="step"' : ''}>${esc(linkedDelivery ? deliveryStatusLabel(stage) : titleCase(stage))}</li>`).join('')}</ol><dl><dt>${esc(profile.nouns.customer)}</dt><dd>${esc(contact?.name || record.customer || 'Not assigned')}</dd>${contact?.company ? `<dt>Company</dt><dd>${esc(contact.company)}</dd>` : ''}${completed}<dt>Target date</dt><dd${workPriority(record).overdue ? ' class="business-deadline-late"' : ''}>${linkedDelivery ? deliveryTargetMarkup(record.due) : esc(dateLabel(record.due))}${workPriority(record).overdue ? ' · Overdue' : ''}</dd>${related}<dt>Status</dt><dd>${esc(linkedDelivery ? deliveryStatusLabel(record.status) : titleCase(record.status))}</dd>${record.updatedAt ? `<dt>Last updated</dt><dd>${esc(new Date(record.updatedAt).toLocaleString())}</dd>` : ''}</dl>${googleCalendarLinks}${openProject}${openClient}${jobDeliverables(record)}${canReadProjectFinance(record) ? '<section class="project-finance project-campaigns" aria-labelledby="project-campaigns-title" data-project-campaigns-slot></section><section class="project-finance" aria-labelledby="project-finance-title" data-project-finance-slot></section>' : ''}<h3>Brief & notes</h3><p class="business-record-notes">${esc(record.notes || 'No notes saved.')}</p>${checklist.length ? `<h3>Checklist</h3><ul>${checklist.map(step => `<li>${esc(step)}</li>`).join('')}</ul>` : ''}${state.canManage ? `<div class="business-detail-actions"><button class="business-button" type="button" data-edit-record="${esc(record.id)}">Edit record</button>${canDraftInvoice(record) ? `<button class="business-button" type="button" data-draft-project-invoice="${esc(record.id)}">Draft invoice</button>` : ""}${quoteDraft}${calendarDraft}${originalRequest}${reopen}${next ? `<button type="button" class="business-button business-button-primary" data-advance-record="${esc(record.id)}"${state.busy || blocked ? ' disabled' : ''}>${linkedDelivery && next === 'complete' ? 'Record delivery' : 'Move to ' + esc(titleCase(next))}</button>` : ''}</div>${blocked ? `<p class="business-card-blocker">${esc(blocked)}</p>` : ''}` : '<p class="business-record-readonly">Read-only record</p>'}${record.localDraft ? '<p class="business-record-readonly">Local draft · not synced</p>' : ''}</aside>`;
  }

  function enterpriseDueCell(record, deliveryQueue) {
    const { overdue, today } = deliveryQueue
      ? { overdue: record.due < deliveryWindow.today, today: record.due === deliveryWindow.today }
      : workPriority(record);
    return `<td${overdue ? ' class="business-deadline-late"' : ''}>${overdue ? 'Overdue · ' : today ? 'Today · ' : ''}${esc(dateLabel(record.due))}</td>`;
  }

  function showingProjectStart() {
    return chicagoShotsSavedJobs && state.section === 'projects' &&
      state.status === 'ready' && state.canManage && canManageActiveOrg() &&
      !state.editor && !linkedProjectUnavailable && !state.search && state.filter === 'all' && state.type === 'all' &&
      !state.records.some(record => ['project', 'automation'].includes(record.kind));
  }

  function projectStartPanel() {
    return `<section class="business-panel business-work-panel" aria-label="Projects" data-project-start-sources>
        <header class="business-panel-heading"><h1>Projects</h1></header>
        <div class="business-empty">
          <h2>Start your first project</h2>
          <p>Open a saved request or calendar event to draft a project, or enter the work here.</p>
          <div class="business-detail-actions">
            <button class="business-button business-button-primary" type="button" data-new-business-work>New project</button>
            <button class="business-button" type="button" data-log-completed-project>Log completed work</button>
            <button class="business-button" type="button" data-business-route="business-bookings">Client requests</button>
            <button class="business-button" type="button" data-business-route="business-calendar">Google Calendar</button>
          </div>
        </div>
      </section>`;
  }

  function enterpriseWorkList() {
    const records = visibleRecords(), pageSize = enterpriseWorkPageSize, pages = Math.max(1, Math.ceil(records.length / pageSize)); state.page = Math.min(state.page, pages);
    const page = records.slice((state.page - 1) * pageSize, state.page * pageSize);
    const selected = page.find(record => record.id === state.selectedId) || (linkedProjectUnavailable ? undefined : page[0]); state.selectedId = selected?.id || '';
    const kinds = sectionKinds(state.section, profile), flows = profile.workflows.filter(flow => kinds.includes(flow.kind)), section = profile.sections.find(item => item.id === state.section);
    const title = state.section === 'overview' ? 'Priority work' : section?.label || titleCase(state.section);
    const projectList = chicagoShots && state.section === 'projects';
    const canCreate = state.canManage && state.status === 'ready';
    const deliveryQueue = showingDeliveryQueue();
    const unbilledWork = showingUnbilledWork();
    const worklistTitle = unbilledWork ? 'Completed work without a linked invoice' : deliveryQueue ? 'Due deliverables' : title;
    const worklistUnit = unbilledWork ? 'project' : 'record';
    const showCompletionDate = projectList && (state.filter === 'complete' || unbilledWork);
    const filtered = state.search || state.type !== 'all' || (state.filter !== 'all' && !unbilledWork);
    const newWorkflow = deliveryQueue ? flows.find(flow => flow.kind === 'delivery') : flows[0];
    const filters = [['all', 'All stages'], ['open', 'In progress'], ['review', 'In review'], ['ready', 'Ready'], ['complete', 'Completed']];
    if (chicagoShotsSavedJobs && state.section === 'deliverables') filters.push([deliveryQueueFilter, 'Due deliverables']);
    if (canReviewUnbilledWork() || unbilledWork) filters.push([unbilledFilter, 'Unbilled work']);
    return `<section class="business-panel business-work-panel business-record-console" aria-label="${esc(worklistTitle)}"${unbilledWork ? ' data-business-unbilled-work' : ''}><header class="business-panel-heading"><div><${state.section === "overview" ? "h2" : "h1"}>${esc(worklistTitle)}</${state.section === "overview" ? "h2" : "h1"}><p>${state.status === 'ready'
      ? `${records.length} ${worklistUnit}${records.length === 1 ? '' : 's'}${unbilledWork ? '' : ' · ' + (deliveryQueue
        ? 'Due through ' + completedDateMarkup(deliveryWindow.through)
        : 'overdue, deadlines and reviews first')}`
      : 'Current saved workspace records'}</p></div>${unbilledWork ? '' : `<div class="business-detail-actions">${projectList ? `<button type="button" class="business-button" data-log-completed-project${canCreate ? '' : ' disabled'}>Log completed work</button>` : ''}${newWorkflow ? `<button type="button" class="business-button business-button-primary" data-new-business-work${!state.canManage || state.status !== 'ready' ? ' disabled' : ''}>+ ${esc(newWorkflow.label)}</button>` : ''}</div>`}</header><div class="business-work-filters"><label class="business-search"><span class="business-sr-only">Search this business's work</span><input type="search" placeholder="Search work, contacts or notes" value="${esc(state.search)}" data-business-search></label>${unbilledWork ? '' : `<label><span class="business-sr-only">Filter workflow</span><select data-business-type><option value="all">All workflows</option>${flows.map(flow => `<option value="${esc(flow.kind)}"${state.type === flow.kind ? ' selected' : ''}>${esc(flow.plural)}</option>`).join('')}</select></label>`}<label><span class="business-sr-only">${chicagoShotsSavedJobs && state.section === 'deliverables' ? 'Filter deliverables' : 'Filter stage'}</span><select data-business-filter>${filters.map(([id,label]) => `<option value="${id}"${state.filter === id ? ' selected' : ''}>${label}</option>`).join('')}</select></label></div>${state.status === 'loading' ? '<div class="business-empty" role="status"><h3>Loading records…</h3></div>' : state.status === 'error' ? '<div class="business-empty"><h3>Records are unavailable</h3><button type="button" class="business-button" data-business-retry>Try again</button></div>' : records.length ? `<div class="business-record-workspace"><div class="business-record-list"><div class="business-record-table-wrap" role="region" aria-label="Saved work records" tabindex="0"><table class="business-record-table"><thead><tr><th scope="col">${unbilledWork ? 'Project' : 'Work item'}</th>${unbilledWork ? '' : '<th scope="col">Workflow</th><th scope="col">Stage</th>'}<th scope="col">${deliveryQueue ? 'Project' : projectList ? 'Client / company' : 'Contact'}</th><th scope="col">${showCompletionDate ? 'Completed on' : 'Due'}</th></tr></thead><tbody>${page.map(record => `<tr data-business-record="${esc(record.id)}"${record.id === state.selectedId ? ' class="is-selected"' : ''}><th scope="row"><button type="button" data-select-business-record="${esc(record.id)}" aria-pressed="${record.id === state.selectedId}">${esc(record.title)}</button>${record.localDraft ? '<small>Local draft</small>' : ''}</th>${unbilledWork ? '' : `<td>${esc(profile.workflows.find(flow => flow.kind === record.kind)?.label || titleCase(record.kind))}</td><td><span class="business-stage stage-${esc(record.status)}">${esc(titleCase(record.status))}</span></td>`}<td>${deliveryQueue ? esc(deliveryProject(record)?.title) : `${esc(linkedClient(record)?.name || record.customer || '—')}${linkedClient(record)?.company ? `<small>${esc(linkedClient(record).company)}</small>` : ''}`}</td>${showCompletionDate ? `<td>${completedDateMarkup(record.completedOn)}</td>` : `${enterpriseDueCell(record, deliveryQueue)}`}</tr>`).join('')}</tbody></table></div><footer class="business-record-pagination"><span>${(state.page - 1) * pageSize + 1}–${Math.min(state.page * pageSize, records.length)} of ${records.length}</span><div><button type="button" class="business-button" data-business-page="prev"${state.page === 1 ? ' disabled' : ''}>Previous</button><button type="button" class="business-button" data-business-page="next"${state.page === pages ? ' disabled' : ''}>Next</button></div></footer></div>${recordDetail(selected)}</div>` : `<div class="business-empty"><h3>${filtered ? 'No matching work' : unbilledWork ? 'No completed projects without a linked invoice' : state.focus !== 'all' ? 'Nothing in this focus' : state.section === 'overview' ? 'No open work' : 'No ' + title.toLowerCase() + ' yet'}</h3><p>${filtered ? 'Try another search, workflow or stage.' : unbilledWork ? '' : state.focus !== 'all' ? 'Choose All open to return to the full queue.' : 'Create a work record to track the brief, deadlines and review.'}</p></div>`}</section>`;
  }

  function workCard(record) {
    const workflow = profile.workflows.find((item) => item.kind === record.kind);
    if (!workflow) return "";
    const next = workflow.stages[workflow.stages.indexOf(record.status) + 1];
    const blocked = next ? validateBusinessWorkItem(profile, record, next) : "";
    return `<article class="business-work-card" data-business-record="${esc(record.id)}">
      <div class="business-card-meta"><span>${esc(workflow.label)}</span><span class="business-stage stage-${esc(record.status)}">${esc(titleCase(record.status))}</span></div>
      <h3>${esc(record.title)}</h3><p>${esc(record.kind === "gear" ? record.metadata?.assetTag || "No asset tag recorded" : record.customer || `No ${profile.nouns.customer.toLowerCase()} assigned`)}</p>
      ${record.kind === "gear" ? `<p>${esc(record.metadata?.location || "Location not recorded")} · ${esc(record.metadata?.checkoutTo || "Unassigned")}</p>` : ""}
      ${record.notes ? `<p class="business-note-preview">${esc(record.notes)}</p>` : ""}
      <div class="business-card-details"><span class="${workPriority(record).overdue ? "business-deadline-late" : ""}">${workPriority(record).overdue ? "Overdue · " : workPriority(record).today ? "Today · " : ""}${esc(dateLabel(record.due))}</span>${record.metadata?.quantity ? `<span>Qty ${esc(record.metadata.quantity)}</span>` : ""}${record.metadata?.rightsStatus === "pending" ? '<span class="business-rights-pending">Permission pending</span>' : ""}</div>
      <div class="business-card-actions"><button type="button" class="business-button business-button-subtle" data-edit-record="${esc(record.id)}" ${!state.canManage ? "disabled" : ""}>Edit details</button>${next ? `<button type="button" class="business-button business-button-small" data-advance-record="${esc(record.id)}" title="${esc(blocked || `Move to ${titleCase(next)}`)}" ${state.busy || !state.canManage || blocked ? "disabled" : ""}>${esc(titleCase(next))} <span aria-hidden="true">→</span></button>` : '<span class="business-finished">Stage complete</span>'}</div>
      ${blocked ? `<small class="business-card-blocker">${esc(blocked)}</small>` : ""}
    </article>`;
  }

  function gearRecords() {
    return state.records.filter(record => recordScope(record) === businessId && record.kind === "gear");
  }
  function focusGearAction(id) {
    const edit = [...root.querySelectorAll("[data-edit-record]")].find(button => button.dataset.editRecord === id);
    (edit || root.querySelector("[data-new-business-work]"))?.focus();
  }
  function workList() {
    if (profile.id === "client-chicagoshots" && state.section === "gear") return renderGearInventory(gearRecords(), state, { canRefresh: remote });
    if (enterprise) return enterpriseWorkList();
    const records = visibleRecords();
    const kinds = sectionKinds(state.section, profile);
    const workflows = profile.workflows.filter((flow) => kinds.includes(flow.kind));
    const section = profile.sections.find((item) => item.id === state.section);
    const title = state.section === "overview" ? "Next up" : section?.label || titleCase(state.section);
    const heading = state.section === "overview" ? "h2" : "h1";
    const emptyTitle = state.section === "overview" ? state.focus === "all" ? "No open work" : "Nothing in this focus" : `No ${title.toLowerCase()} yet`;
    return `<section class="business-panel business-work-panel" aria-label="${esc(title)}"><div class="business-panel-heading"><${heading}>${esc(title)}</${heading}>${workflows.length ? `<button type="button" class="business-button business-button-primary" data-new-business-work ${!state.canManage || state.status !== "ready" ? "disabled" : ""}>+ ${esc(workflows[0].label)}</button>` : ""}</div>
      <div class="business-work-filters"><label class="business-search"><span class="business-sr-only">Search this business's work</span><input type="search" placeholder="Search ${esc(profile.nouns.work.toLowerCase())}…" value="${esc(state.search)}" data-business-search></label><label><span class="business-sr-only">Filter stage</span><select data-business-filter><option value="all" ${state.filter === "all" ? "selected" : ""}>All stages</option><option value="open" ${state.filter === "open" ? "selected" : ""}>In progress</option><option value="review" ${state.filter === "review" ? "selected" : ""}>In review</option><option value="ready" ${state.filter === "ready" ? "selected" : ""}>Ready</option><option value="complete" ${state.filter === "complete" ? "selected" : ""}>Completed</option></select></label></div>
      ${state.status === "loading" ? '<div class="business-empty" role="status"><h3>Loading records…</h3></div>' : state.status === "error" ? '<div class="business-empty"><h3>Records are unavailable</h3><p>Reconnect to load saved work.</p><button type="button" class="business-button" data-business-retry>Try again</button></div>' : records.length ? `<div class="business-work-grid">${records.slice(0, state.section === "overview" ? 6 : 200).map(workCard).join("")}</div>` : `<div class="business-empty"><h3>${state.search || state.filter !== "all" ? "No matching work" : esc(emptyTitle)}</h3><p>${state.search || state.filter !== "all" ? "Try another search or stage." : state.section === "overview" ? "Open work is ordered by overdue dates, today’s deadlines, and reviews. Choose All open to return to the full queue." : workflows[0]?.detail || "Saved records will appear here."}</p></div>`}
      ${state.section === "overview" && records.length > 6 ? '<p class="business-muted">Showing 6 open items. Use the top menu to open a full list.</p>' : ""}
    </section>`;
  }

  function focusView() {
    const records = state.records.filter((record) => recordScope(record) === businessId && record.kind !== "gear" && workPriority(record).open);
    const choices = [["all", "All open"], ["overdue", "Overdue"], ["today", "Due today"], ["review", "Needs review"], ["unscheduled", "Needs a date"]];
    return `<div class="business-focus" role="group" aria-label="Focus your work">${choices.map(([key, label]) => `<button type="button" class="business-button" data-business-focus="${key}" aria-pressed="${state.focus === key}" ${state.status !== "ready" ? "disabled" : ""}>${label}<span>${state.status !== "ready" ? "—" : key === "all" ? records.length : records.filter((record) => workPriority(record)[key]).length}</span></button>`).join("")}</div>`;
  }

  function templatesView() {
    const receipt = state.savedReceipt, record = receipt && receipt.identity === capturedIdentity && receipt.businessId === businessId && currentRecord(receipt.id);
    const acknowledged = record && record.kind === receipt.kind && (receipt.source === 'local' || record.version === receipt.version);
    const available = state.canManage && state.status === 'ready';
    const emailAvailable = available && remote && profile.id === 'client-chicagoshots';
    return `<section class="business-panel">
      <div class="business-panel-heading"><h1>Templates</h1></div>
      ${acknowledged ? `<div class="business-notice"><strong>${esc(receipt.title)}</strong><p>${receipt.source === 'server' ? 'Saved in this workspace.' : 'Saved as a local browser draft.'}</p><button type="button" class="business-button business-button-primary" data-open-saved-plan="${esc(receipt.id)}">Open saved plan</button></div>` : ''}
      ${emailAvailable ? '<div data-template-email-mount></div>' : ''}
      <div class="business-template-grid">${profile.templates.map((item) => `<article class="business-template-card">
        <h3>${esc(item.title)}</h3><p>${esc(item.description)}</p>
        <ul>${item.checklist.map(step => `<li>${esc(step)}</li>`).join('')}</ul>
        <div class="template-email-card-actions"><button type="button" class="business-text-button" data-business-template="${esc(item.id)}" ${available ? '' : 'disabled'}>Use template <span aria-hidden="true">↗</span></button>
        ${emailAvailable ? `<button type="button" class="business-button business-button-small" data-template-email-open="${esc(item.id)}">Personalize email</button>` : ''}</div>
      </article>`).join('') || '<p class="business-muted">No templates configured.</p>'}</div>
    </section>`;
  }

  function calendarView() {
    if (usesGoogleCalendar(state.section)) return '<div data-workspace-calendar-mount></div>';
    if (state.status !== "ready") return workList();
    const dated = visibleRecords().filter((record) => record.due).sort((a, b) => a.due.localeCompare(b.due));
    const unscheduled = visibleRecords().filter((record) => !record.due && record.status !== "complete");
    return `<section class="business-panel business-calendar"><div class="business-panel-heading"><h1>Calendar</h1><button type="button" class="business-button business-button-primary" data-new-business-work ${state.canManage ? "" : "disabled"}>+ Shoot plan</button></div>${dated.length ? `<div class="business-agenda">${dated.map((record) => `<article class="business-agenda-row"><time datetime="${esc(record.due)}">${esc(dateLabel(record.due))}</time><div><strong>${esc(record.title)}</strong><p>${esc(record.customer || "Client not assigned")} · ${esc(titleCase(record.kind))}</p></div><span>${esc(titleCase(record.status))}</span><button type="button" class="business-button" data-edit-record="${esc(record.id)}" ${state.canManage ? "" : "disabled"}>Open plan</button></article>`).join("")}</div>` : '<div class="business-empty"><h3>No scheduled work</h3><p>Add a shoot plan or give a project a target date.</p></div>'}${unscheduled.length ? `<p class="business-muted">${unscheduled.length} open ${unscheduled.length === 1 ? "plan needs" : "plans need"} a date.</p>` : ""}<p class="business-muted business-calendar-source">${profile.id === "client-chicagoshots" && remote ? "Internal shoot plans and deadlines. Requested client dates are reviewed in Client requests; a date preference is not a confirmed reservation." : 'Saved bookings and project deadlines. External calendars are managed in <button type="button" class="business-text-button" data-business-route="settings">Connections</button>.'}</p></section>`;
  }

  function assetsView() {
    if (remote) return '<div data-workspace-files-mount></div>';
    const assets = scoped(store.state.media, businessId);
    return `<section class="business-panel"><div class="business-panel-heading"><h1>Files</h1><button type="button" class="business-button" data-business-route="content">Open library →</button></div><p class="business-muted">Local browser drafts · sign in to check saved workspace files.</p>${assets.length ? `<div class="business-work-grid">${assets.slice(0, 12).map((asset) => `<article class="business-asset-card"><span class="business-asset-symbol" aria-hidden="true">▧</span><div><h3>${esc(asset.title || asset.name || "Untitled asset")}</h3><p>${esc(asset.type || asset.kind || "Media asset")}</p></div><button type="button" class="business-text-button" data-business-route="content">Open library</button></article>`).join("")}</div>` : '<div class="business-empty"><h3>No local drafts</h3><p>Open the library to upload files or view connected assets.</p></div>'}</section>`;
  }

  function channelsView() {
    return `<section class="business-panel"><div class="business-panel-heading"><h1>${profile.id === 'client-chicagoshots' ? 'Channel settings' : 'Channels'}</h1><button type="button" class="business-button" data-business-route="settings">Manage connections →</button></div>${profile.channels.length ? `<details class="business-channel-shortcuts"><summary>Workspace shortcuts</summary><div class="business-channel-grid">${profile.channels.map((channel) => `<article class="business-channel-card"><span class="business-channel-icon" aria-hidden="true">${esc(channel.name.slice(0, 1))}</span><div><h3>${esc(channel.name)}</h3><p>${esc(channel.detail)}</p></div><button type="button" class="business-button business-button-small" data-business-route="${esc(channel.route)}">Open →</button></article>`).join("")}</div></details>` : ''}${profile.supportEmail ? `<div class="business-support"><span>Customer contact</span><a href="mailto:${esc(profile.supportEmail)}">${esc(profile.supportEmail)}</a></div>` : ""}</section>${remote ? '<div data-intake-workflows-mount></div><div data-channel-readiness-mount></div><div data-website-source-mount></div><div data-workspace-intake-settings></div>' : '<p class="business-muted">Sign in to check connections and manage this workspace’s website and contact form.</p>'}`;
  }

  function deliveryEditorFields(item) {
    if (!chicagoShotsSavedJobs || (item.id && item.kind !== 'delivery')) return '';
    const pinnedProject = item.deliveryJobId ? currentRecord(item.deliveryJobId) : null;
    const projects = state.records.filter(row => savedJobRecord(row, 'project')).sort((a, b) => a.title.localeCompare(b.title));
    const selectedProjectId = item.deliveryJobId || item.projectId || '';
    const stages = profile.workflows.find(row => row.kind === 'delivery').stages;
    return `<fieldset class="business-delivery-fields business-form-wide" data-delivery-fields${item.kind === 'delivery' ? '' : ' hidden'}>
      <legend>Delivery</legend>
      ${item.deliveryJobId ? `<p>Project <strong>${esc(pinnedProject?.title || 'Saved project unavailable')}</strong></p><input type="hidden" name="projectId" value="${esc(item.deliveryJobId)}">`
      : `<label>Linked project<select name="projectId">
        ${!selectedProjectId ? '<option value="">No linked project</option>' : ''}
        ${selectedProjectId && !projects.some(row => row.id === selectedProjectId) ? `<option value="${esc(selectedProjectId)}">Saved project unavailable</option>` : ''}
        ${projects.map(row => {
          const details = [row.title, linkedClient(row)?.company || row.customer, validInvoiceIssuedOn(row.due, '9999-12-31') ? row.due : ''].filter(Boolean);
          return `<option value="${esc(row.id)}"${selectedProjectId === row.id ? ' selected' : ''}>${esc(details.join(' · '))}</option>`;
        }).join('')}
      </select></label>`}
      <label data-delivery-stage>Delivery status<select name="deliveryStatus">${stages.map(stage => `<option value="${esc(stage)}"${item.status === stage ? ' selected' : ''}>${esc(deliveryStatusLabel(stage))}</option>`).join('')}</select></label>
      <label data-delivery-date>Actual delivery date<input name="deliveredOn" type="date" max="${invoiceIssuanceToday()}" value="${esc(item.deliveredOn || '')}"></label>
    </fieldset>`;
  }

  function syncDeliveryEditor(form) {
    const fields = form.querySelector('[data-delivery-fields]');
    if (!fields) return;
    const { kind, projectId, deliveryStatus, deliveredOn } = form.elements;
    fields.hidden = kind.value !== 'delivery';
    projectId.disabled = fields.hidden;
    const linked = !fields.hidden && Boolean(projectId.value);
    deliveryStatus.closest('label').hidden = !linked;
    deliveryStatus.disabled = !linked || Boolean(state.editor?.recordPastDelivery);
    deliveredOn.required = linked && deliveryStatus.value === 'complete';
    deliveredOn.closest('label').hidden = deliveredOn.disabled = !deliveredOn.required;
  }

  function deliveryEditorChanges(form, editor, item, formError) {
    const { projectId, deliveryStatus, deliveredOn } = form.elements;
    const selectedId = editor.deliveryJobId || projectId?.value;
    if (!selectedId && !editor.projectId) return true;
    if (!selectedId || !savedJobRecord(currentRecord(selectedId), 'project')) {
      formError.textContent = 'Choose a saved ChicagoShots project.';
      projectId?.focus();
      return false;
    }
    item.status = deliveryStatus.value;
    if (selectedId !== editor.projectId) item.projectId = selectedId;
    if (item.status !== 'complete') return true;
    if (!validInvoiceIssuedOn(deliveredOn.value)) {
      formError.textContent = 'Choose the actual delivery date through today in Chicago.';
      deliveredOn.focus();
      return false;
    }
    if (deliveredOn.value !== editor.deliveredOn || currentRecord(editor.id)?.status !== 'complete') {
      item.deliveredOn = deliveredOn.value;
    }
    return true;
  }

  function lockRecordCreate(form, locked) {
    for (const field of form.querySelectorAll('.business-form-grid :is(input, select, textarea)')) {
      if (locked && !field.disabled) {
        field.disabled = true;
        field.dataset.recordSaveLocked = '';
      } else if (!locked && field.hasAttribute('data-record-save-locked')) {
        field.disabled = false;
        delete field.dataset.recordSaveLocked;
      }
    }
  }

  function readWorkEditorItem(form, editor, formError) {
    const data = new FormData(form);
    const item = {
      kind: editor.id || editor.recordCompletion || editor.deliveryJobId || editor.eventProjectDraft || editor.mailProjectDraft ? editor.kind : String(data.get('kind') || ''),
      title: String(data.get('title') || '').trim(),
      status: editor.status || 'draft',
      customer: String(data.get('customer') || '').trim(),
      due: String(data.get('due') || ''),
      notes: String(data.get('notes') || '').trim(),
      metadata: {
        ...editor.metadata,
        channel: String(data.get('channel') || '').trim(),
        ...(profile.id === 'occasionally-odd' ? {
          quantity: Number(data.get('quantity') || 1),
          rightsStatus: String(data.get('rightsStatus') || ''),
          rightsReference: String(data.get('rightsReference') || '').trim(),
        } : {}),
      },
    };
    if (chicagoShots && item.kind === 'gear' && data.has('gearCategory')) {
      item.status = String(data.get('gearStatus') || editor.status || 'draft');
      item.customer = editor.customer || '';
      item.metadata = gearEditorMetadata(data, editor.metadata);
    }
    if (item.kind === 'project') {
      const completionField = form.elements.namedItem('completedOn');
      if (completionField && data.has('completedOn')) {
        const completedOn = String(data.get('completedOn') || '');
        if (editor.recordCompletion || completedOn !== completionField.defaultValue) {
          if ((!completedOn && completionField.required) || (completedOn && !validInvoiceIssuedOn(completedOn))) {
            formError.textContent = projectRecordErrors.get('PROJECT_COMPLETION_DATE_INVALID');
            completionField.focus();
            return null;
          }
          item.completedOn = completedOn || null;
        }
      }
      const clientPicker = form.elements.namedItem('clientContactId');
      const pinnedClient = editor.invoiceProjectDraft?.clientContactId;
      if (pinnedClient) item.clientContactId = pinnedClient;
      else if (clientPicker?.dataset.changed === 'true' && data.has('clientContactId')) {
        const clientContactId = clientPicker.value || null;
        if (clientContactId !== (editor.clientContactId || null)) item.clientContactId = clientContactId;
      }
    }
    if (!item.metadata.rightsStatus) delete item.metadata.rightsStatus;
    if (chicagoShotsSavedJobs && item.kind === 'delivery' && !deliveryEditorChanges(form, editor, item, formError)) return null;
    return item;
  }

  function editorView() {
    const item = state.editor;
    if (!item) return "";
    const metadata = item.metadata || {};
    const invoiceDraft = item.invoiceProjectDraft;
    const mailDraft = item.mailProjectDraft;
    const isOdd = profile.id === "occasionally-odd";
    const flow = profile.workflows.find((workflow) => workflow.kind === item.kind);
    const isGear = chicagoShots && item.kind === "gear";
    const savedCompletion = validInvoiceIssuedOn(item.completedOn) ? item.completedOn : "";
    const showCompletion = item.kind === 'project' && (item.status === 'complete' || item.completedOn);
    const requiresCompletion = item.recordCompletion || (item.status === 'complete' && Boolean(savedCompletion));
    const addClient = canCreateProjectClient(item) ? '<div class="business-form-wide" data-project-field data-job-client-slot>' +
      '<button type="button" class="business-button business-button-subtle" data-job-client-add aria-expanded="false">Add client</button>' +
      '<div data-job-client-fields></div><p class="business-muted" role="status" data-job-client-status></p></div>' : '';
    const projectFields = chicagoShots && (!item.id || item.kind === 'project')
      ? `${showCompletion ? `<label data-project-field>${item.status === 'complete' ? "Completed on" : "Last completed"}<input name="completedOn" type="date" max="${invoiceIssuanceToday()}" value="${esc(item.recordCompletion ? "" : savedCompletion)}"${requiresCompletion ? ' required' : ''}></label>` : ''}
        ${remote ? `<label data-project-field${item.kind === 'project' ? '' : ' hidden'}>Linked CRM contact<select name="clientContactId"></select></label>` : ''}${addClient}`
      : '';
    const heading = invoiceDraft ? "Log completed work" : mailDraft ? "Draft job from Gmail" : item.recordPastDelivery ? "Record past delivery" : item.id ? item.title : flow?.label || "New work";
    const saveLabel = invoiceDraft || mailDraft ? "Save job" : item.recordPastDelivery ? "Save delivery" : "Save";
    const pastDeliveryFields = item.recordPastDelivery ? `
      <input type="hidden" name="kind" value="delivery">
      <label class="business-form-wide">Deliverable title<input name="title" required maxlength="180" value="${esc(item.title)}" placeholder="Game recap and highlight clips"></label>
      ${deliveryEditorFields(item)}
      <label class="business-form-wide">Delivery notes (optional)<textarea name="notes" rows="3" maxlength="6000">${esc(item.notes)}</textarea></label>` : "";
    return `<section class="business-editor business-panel" aria-labelledby="business-editor-heading"><div class="business-panel-heading"><div>${invoiceDraft || item.recordPastDelivery ? "" : `<p class="business-eyebrow">${item.reopenForReview ? "Reopen for review" : item.id ? "Edit" : isGear ? "Add gear" : "New draft"} · ${esc(profile.name)}</p>`}<h2 id="business-editor-heading">${esc(heading)}</h2></div><button type="button" class="business-button business-button-subtle" data-business-cancel>Close</button></div><form data-business-editor${item.eventProjectDraft ? ' data-event-project-draft' : invoiceDraft ? ' data-invoice-project-draft' : mailDraft ? ' data-mail-project-draft' : ''}>
      ${invoiceDraft ? `<p class="business-muted">Invoice ${esc(invoiceDraft.invoiceNumber)}${invoiceDraft.billedName ? ` · ${esc(invoiceDraft.billedName)}` : ""}</p>` : ""}
      <div class="business-form-grid">${isGear ? renderGearEditorFields(item) : pastDeliveryFields || `<label class="business-form-wide">Title<input name="title" required maxlength="180" value="${esc(item.title)}" placeholder="${esc(isOdd ? "Custom autumn porch sign" : profile.id === "client-chicagoshots" ? "Team media-day shoot" : "Client website launch")}"></label>
      ${!invoiceDraft ? `<label>Workflow<select name="kind" ${item.id || item.recordCompletion || item.deliveryJobId || item.eventProjectDraft || mailDraft ? "disabled" : ""}>${profile.workflows.map((workflow) => `<option value="${esc(workflow.kind)}" ${item.kind === workflow.kind ? "selected" : ""}>${esc(workflow.label)}</option>`).join("")}</select></label>` : ""}${!invoiceDraft?.clientContactId ? `<label>${esc(profile.nouns.customer)}<input name="customer" maxlength="180" value="${esc(item.customer)}" placeholder="Optional"></label>` : ""}
      ${projectFields}${!invoiceDraft ? `<label>Target date<input name="due" type="date" value="${esc(String(item.due || "").slice(0, 10))}"></label><label>Channel / delivery destination<input name="channel" maxlength="120" value="${esc(metadata.channel)}" placeholder="Optional"></label>` : ""}
      ${invoiceDraft ? "" : deliveryEditorFields(item)}
      ${isOdd ? `<label>Quantity<input name="quantity" type="number" min="1" max="100000" step="1" value="${esc(metadata.quantity || 1)}"></label><label>Design rights<select name="rightsStatus"><option value="">Choose when relevant</option><option value="original" ${metadata.rightsStatus === "original" ? "selected" : ""}>Original design / permission not required</option><option value="pending" ${metadata.rightsStatus === "pending" ? "selected" : ""}>Permission required · pending</option><option value="authorized" ${metadata.rightsStatus === "authorized" ? "selected" : ""}>Written authorization held</option></select></label><label class="business-form-wide">Authorization reference<input name="rightsReference" maxlength="500" value="${esc(metadata.rightsReference)}" placeholder="Agreement reference, approved use, and expiry — never credentials"></label>` : ""}
      <label class="business-form-wide">Brief & notes<textarea name="notes" rows="7" maxlength="6000" placeholder="Requirements, deliverables, milestones, and review notes">${esc(item.notes)}</textarea></label>
      ${metadata.checklist?.length ? `<fieldset class="business-form-wide business-checklist"><legend>Template checklist</legend>${metadata.checklist.map((step) => `<div>○ ${esc(step)}</div>`).join("")}</fieldset>` : ""}`}</div>
      <div class="business-form-footer"><p>${invoiceDraft ? "Review the invoice link after saving." : remote ? `Saves to ${esc(profile.name)}.` : "Saves as a local draft in this browser."}</p>
      ${invoiceDraft?.clientContactId ? '<button type="button" class="business-button" data-invoice-project-client-retry hidden>Retry CRM contact</button>' : ""}
      <button type="submit" class="business-button business-button-primary" ${state.busy ? "disabled" : ""}>${state.busy ? "Saving…" : saveLabel}</button></div><p class="business-form-error" role="alert" data-business-form-error></p>
      ${remote && chicagoShots && item.id && ['project', 'delivery'].includes(item.kind) ? `<p data-business-reload-record-slot hidden><button type="button" class="business-button" data-business-reload-record>Reload saved ${item.kind === 'delivery' ? 'deliverable' : 'job'}</button></p>` : ''}
    </form></section>`;
  }

  function paint() {
    const retainWorkflow = workflowRoot && workflowController?.active();
    const retainedEditor = editorRoot?.isConnected && state.editor && state.editor === editorState ? editorRoot : null;
    if (!active()) return;
    const focusedControl = root.ownerDocument?.activeElement;
    const focusedFinanceControl = projectFinanceRoot?.contains(focusedControl) ? focusedControl : null;
    const focusedDeliveryId = state.section === 'projects' && focusedControl?.isConnected && root.contains?.(focusedControl)
      ? focusedControl?.dataset?.jobDeliverable : undefined;
    const restoreDeliveryFilterFocus = showingDeliveryQueue() &&
      focusedControl === root.querySelector('[data-business-filter]');
    const focusedHeading = root.querySelector('[data-business-record-detail] h2[tabindex="-1"]');
    const restoreProjectFocus = focusedHeading && root.ownerDocument.activeElement === focusedHeading &&
      focusedHeading.closest('[data-business-record-detail]').dataset.businessRecordDetail === state.selectedId;
    const projectBookingVisible = requestDeskOnly;
    retainedEditor?.remove();
    channelController?.destroy(); channelController = null;
    websiteController?.destroy(); websiteController = null;
    intakeController?.destroy(); intakeController = null;
    if (state.section !== "overview" || !remote) { customSummaryController?.destroy(); customSummaryController = null; customSummaryRoot = null; }
    const projectStartVisible = showingProjectStart();
    root.innerHTML = `<div class="business-hub business-${esc(profile.id)}${enterprise ? ' business-enterprise-home' : ''}" data-business-hub="${esc(businessId)}" aria-busy="${state.status === "loading"}">
      ${state.error ? `<div class="business-alert" role="alert">${esc(state.error)}</div>` : ""}${state.notice ? `<div class="business-notice" role="status">${esc(state.notice)}</div>` : ""}
      ${needsWorkspaceRecords(state.section) && state.status === "ready" && !state.canManage ? '<div class="business-notice">View-only access. Your business administrator manages records.</div>' : ""}
      ${editorView()}
      ${projectBookingVisible ? '<div data-project-booking-mount></div>' : ''}
      ${projectStartVisible ? projectStartPanel() : ''}
      ${remote && profile.id === 'client-chicagoshots' && state.section === 'projects' && !showingUnbilledWork() && (state.status === 'ready' ? state.canManage : canManageLocalBusiness(ctx.session)) ? '<div data-incoming-projects-mount></div>' : ''}
      ${remote && ctx.session?.database === true && ['owner','admin'].includes(ctx.session?.orgRole) && profile.id === 'client-chicagoshots' && state.section === 'deliverables' && !showingDeliveryQueue() ? '<div data-studio-deliverables-mount></div>' : ''}
      ${requestDeskOnly || projectStartVisible ? '' : state.section === "overview" ? `<div class="business-page-heading"><div><p class="business-eyebrow">${esc(profile.name)} / Work overview</p><h1>${profile.id === "client-chicagoshots" ? "Studio desk" : profile.id === "hot-flash-docs" ? 'Episode desk' : profile.id === 'gridiron-queens' ? 'Coverage desk' : profile.id === "occasionally-odd" ? "Workroom" : "Project desk"}</h1><p class="business-muted">${profile.id === "client-chicagoshots" ? "Shoots, edits, and client handoffs — in priority order." : "Deadlines, reviews, and the next steps for your saved work."}</p></div></div>${enterprise ? `${metrics()}<div class="business-overview-grid"><div class="business-work-primary">${focusView()}${workList()}</div>${remote ? '<aside class="business-operating-rail" aria-label="Decisions and workspace status"><div data-workspace-pulse-mount></div></aside>' : ''}</div>${remote ? `<details class="business-secondary" data-business-disclosure="workflows"${disclosures.get('workflows') || options.initialWorkflowFocus && (options.isWorkflowFocusCurrent?.() ?? true) ? ' open' : ''}><summary>Incoming workflows, setup & receipts</summary><div data-intake-workflows-mount></div></details><details class="business-secondary" data-business-disclosure="records"${disclosures.get('records') ? ' open' : ''}><summary>Custom records overview</summary><div data-custom-records-summary></div></details>` : ''}` : `${remote ? '<div data-workspace-pulse-mount></div><div data-intake-workflows-mount></div>' : ''}${metrics()}${focusView()}${remote ? '<div data-custom-records-summary></div>' : ''}${workList()}`}` : state.section === "calendar" ? calendarView() : state.section === "templates" ? templatesView() : state.section === "assets" ? assetsView() : state.section === "channels" ? channelsView() : workList()}
    </div>`;
    if (retainedEditor) root.querySelector('.business-editor')?.replaceWith(retainedEditor);
    editorRoot = root.querySelector('.business-editor'); editorState = state.editor;
    bind();
    syncProjectFinance();
    syncProjectCampaigns();
    if (focusedFinanceControl && projectFinanceRoot?.contains(focusedFinanceControl)) focusedFinanceControl.focus({ preventScroll: true });
    if (restoreProjectFocus) focusBusinessConnection(root.querySelector('[data-business-record-detail] h2'), { isCurrent: active, scroll: false });
    if (focusedDeliveryId) focusBusinessConnection(deliveryRow(focusedDeliveryId), { isCurrent: active, scroll: false });
    if (restoreDeliveryFilterFocus) root.querySelector('[data-business-filter]')?.focus({ preventScroll: true });
    const studioDeliverablesSlot = root.querySelector('[data-studio-deliverables-mount]');
    if (studioDeliverablesSlot) {
      if (studioDeliverablesRoot && studioDeliverablesController?.active()) studioDeliverablesSlot.replaceWith(studioDeliverablesRoot);
      else { studioDeliverablesRoot = studioDeliverablesSlot; studioDeliverablesController = renderStudioDeliverables(studioDeliverablesSlot, { getTenant: () => currentWs(), getToken: () => session.token?.() || '', getSessionId: () => ctx.session?.sessionId || '', getIdentity: () => JSON.stringify([ctx.session?.userId || '', ctx.session?.orgRole || '', ctx.session?.role || '']), isActive: active, onDenied: () => { if (active()) invalidate(); }, onOpenStudio: () => navigate('chicagoshots'), onOpenLibrary: () => navigate('content') }); }
    } else { studioDeliverablesController?.destroy(); studioDeliverablesController = null; studioDeliverablesRoot = null; }
    const incomingSlot = root.querySelector('[data-incoming-projects-mount]');
    if (incomingSlot) {
      if (incomingRoot && incomingController?.active()) incomingSlot.replaceWith(incomingRoot);
      else { incomingRoot = incomingSlot; incomingController = renderIncomingProjectRequests(incomingSlot, { getTenant: () => currentWs(), getToken: () => session.token?.() || '', getSessionId: () => ctx.session?.sessionId || '', getIdentity: () => JSON.stringify([ctx.session?.userId || '', ctx.session?.orgRole || '', ctx.session?.role || '']), isActive: active, onDenied: () => { if (active()) invalidate(); }, onOpenBookings: () => navigate('business-bookings'), onPlanSaved: record => acceptLinkedProductionPlan(record), onOpenPlan: record => acceptLinkedProductionPlan(record, true) }); }
    } else { incomingController?.destroy(); incomingController = null; incomingRoot = null; }
    const filesSlot = root.querySelector('[data-workspace-files-mount]');
    if (filesSlot) {
      if (filesRoot && filesController?.active()) filesSlot.replaceWith(filesRoot);
      else { filesRoot = filesSlot; filesController = renderWorkspaceFiles(filesSlot, { getTenant: () => currentWs(), getToken: () => session.token?.() || '', getSessionId: () => ctx.session?.sessionId || '', getIdentity: () => JSON.stringify([ctx.session?.userId || '', ctx.session?.orgRole || '', ctx.session?.role || '']), database: ctx.session?.database === true, isActive: active, onDenied: () => { if (active()) invalidate(); }, onOpenLibrary: options.onOpenFileLibrary || (source => navigate(source === 'cloud' ? 'media' : 'content')) }); }
    } else { filesController?.destroy(); filesController = null; filesRoot = null; }
    const calendarSlot = root.querySelector('[data-workspace-calendar-mount]');
    if (calendarSlot) {
      if (calendarRoot && calendarController?.active()) { calendarSlot.replaceWith(calendarRoot); calendarController.update(); }
      else {
        calendarRoot = calendarSlot;
        calendarController = renderWorkspaceCalendar(calendarSlot, {
          getTenant: () => currentWs(), getToken: () => session.token?.() || '',
          getSessionId: () => ctx.session?.sessionId || '',
          getIdentity: () => JSON.stringify([ctx.session?.userId || '', ctx.session?.orgRole || '', ctx.session?.role || '']),
          initialDraft: options.initialCalendarDraft, onDraftProject: options.onDraftCalendarProject, isActive: active,
          onProjectEventSaved: options.onProjectCalendarEventSaved,
          onDenied: () => { if (active()) invalidate(); },
        });
      }
    } else { calendarController?.destroy(); calendarController = null; calendarRoot = null; }
    const bookingSlot = root.querySelector('[data-project-booking-mount]');
    if (bookingSlot) { if (projectBookingRoot && projectBookingController?.active() && projectBookingRoot.querySelector('[data-project-request-desk]')) bookingSlot.replaceWith(projectBookingRoot); else mountProjectBooking(bookingSlot); }
    else { projectBookingController?.destroy(); projectBookingController = null; projectBookingRoot = null; }
    const workflowSlot = root.querySelector('[data-intake-workflows-mount]');
    if (workflowSlot) { if (retainWorkflow) workflowSlot.replaceWith(workflowRoot); else mountWorkflows(workflowSlot); }
    else { workflowController?.destroy(); workflowController = null; workflowRoot = null; }
    const dailySlot = root.querySelector('[data-workspace-pulse-mount]');
    if (dailySlot) {
      if (pulseRoot && pulseController?.active() && pulseRoot.querySelector('[data-workspace-pulse]')) dailySlot.replaceWith(pulseRoot);
      else mountPulse(dailySlot);
    } else { pulseController?.destroy(); pulseController = null; pulseRoot = null; }
    const channelRoot = root.querySelector('[data-channel-readiness-mount]');
    if (channelRoot) mountChannels(channelRoot);
    const websiteRoot = root.querySelector('[data-website-source-mount]');
    if (websiteRoot) mountWebsite(websiteRoot);
    const intakeRoot = root.querySelector('[data-workspace-intake-settings]');
    if (intakeRoot) mountIntake(intakeRoot);
    const summarySlot = root.querySelector('[data-custom-records-summary]');
    if (summarySlot) {
      if (customSummaryRoot && customSummaryController && customSummaryRoot.querySelector('[data-custom-record-summary]')) summarySlot.replaceWith(customSummaryRoot);
      else mountSummary(summarySlot);
    }
  }

  function bindGearImport() {
    const permitted = () => active() && remote && state.canManage && state.section === "gear";
    root.querySelector("[data-gear-import-open]")?.addEventListener("click", () => {
      if (!permitted()) return;
      state.notice = "";
      state.gearImport = { rows: [], selected: new Set(), filename: "", error: "", readId: 0, reading: false, busy: false };
      paint();
      root.querySelector("[data-gear-import-file]")?.focus();
    });
    const preview = state.gearImport;
    if (!preview) return;
    const current = () => permitted() && state.gearImport === preview;
    root.querySelector("[data-gear-import-close]")?.addEventListener("click", () => {
      if (!current() || preview.busy) return;
      state.gearImport = null;
      paint();
      root.querySelector("[data-gear-import-open]")?.focus();
    });
    root.querySelector("[data-gear-import-file]")?.addEventListener("change", async event => {
      const file = event.currentTarget.files?.[0];
      if (!file || !current() || preview.busy) return;
      const read = ++preview.readId;
      preview.reading = true;
      preview.rows = [];
      preview.selected.clear();
      preview.filename = file.name;
      preview.error = "";
      paint();
      let rows = [];
      let failure = "";
      try { rows = await readGearImport(file); }
      catch (error) { failure = error.message; }
      if (!current() || read !== preview.readId) return;
      preview.reading = false;
      preview.rows = rows;
      preview.filename = file.name;
      preview.error = failure;
      preview.selected = new Set(rows.flatMap((row, index) => row.confirmed ? [index] : []));
      paint();
      (root.querySelector("[data-gear-import-form] input[type=checkbox]") || root.querySelector("[data-gear-import-file]"))?.focus();
    });
    const form = root.querySelector("[data-gear-import-form]");
    form?.addEventListener("change", event => {
      const control = event.target;
      if (!current() || control.name !== "gearImportRow") return;
      const index = Number(control.value);
      if (control.checked) preview.selected.add(index);
      else preview.selected.delete(index);
      const submit = form.querySelector("[type=submit]");
      submit.disabled = !preview.selected.size;
      submit.textContent = `Import ${preview.selected.size}${preview.selected.size === 1 ? " item" : " items"}`;
    });
    form?.addEventListener("submit", async event => {
      event.preventDefault();
      if (!current() || preview.reading || preview.busy || !preview.selected.size) return;
      const records = preview.rows.filter((_, index) => preview.selected.has(index)).map(row => row.record);
      preview.busy = true;
      preview.error = "";
      paint();
      try {
        const { imported, skipped } = await recordRequest("/gear-import", "POST", records);
        if (!current()) return;
        if (!Number.isSafeInteger(imported) || !Number.isSafeInteger(skipped) || imported < 0 || skipped < 0 || imported + skipped !== records.length) {
          throw new Error("The import receipt could not be verified. Retry to check the selected items.");
        }
        state.gearImport = null;
        state.search = ""; state.filter = "all"; state.gearCategory = "all"; state.page = 1;
        notify(skipped ? `Imported ${imported}. ${skipped} already saved.` : `Imported ${imported} gear ${imported === 1 ? "item" : "items"}.`);
        await refresh({ refreshSummary: false });
        if (active()) root.querySelector("[data-gear-import-open]")?.focus({ preventScroll: true });
      } catch (error) {
        if (!current()) return;
        preview.busy = false;
        preview.error = error.message;
        paint();
        if ([401, 403].includes(error.status)) await refresh({ refreshSummary: false });
      }
    });
  }

  function bind() {
    if (state.section === "gear") bindGearImport();
    root.querySelector("[data-gear-refresh]")?.addEventListener("click", async () => {
      if (!active()) return;
      await refresh({ refreshSummary: false });
      if (active()) root.querySelector("[data-gear-refresh]")?.focus({ preventScroll: true });
    });
    root.querySelectorAll("[data-gear-filter]").forEach(button => button.addEventListener("click", () => {
      if (!active()) return;
      state.gearCategory = button.dataset.gearFilter;
      state.page = 1;
      paint();
      [...root.querySelectorAll("[data-gear-filter]")].find(node => node.dataset.gearFilter === state.gearCategory)?.focus({ preventScroll: true });
    }));
    const heading = root.querySelector('.business-record-console>.business-panel-heading');
    if (heading) { const reload = root.ownerDocument.createElement('button'); reload.type = 'button'; reload.className = 'business-button'; reload.dataset.businessReload = ''; reload.textContent = 'Refresh'; reload.disabled = state.status === 'loading'; reload.addEventListener('click', () => { if (active()) void refresh({refreshSummary:false}).then(() => { if (active()) root.querySelector('[data-business-reload]')?.focus({preventScroll:true}); }); }); heading.append(reload); }
    root.querySelectorAll("[data-business-focus]").forEach((button) => button.addEventListener("click", () => {
      if (!active()) return;
      state.focus = button.dataset.businessFocus; state.search = ""; state.filter = "all"; state.type = 'all'; state.page = 1; paint();
      root.querySelector(`${button.classList.contains("business-metric") ? ".business-metric" : ".business-focus button"}[data-business-focus="${state.focus}"]`)?.focus();
    }));
    root.querySelector('[data-job-deliverable-record-past]')?.addEventListener('click', event => {
      if (!active() || !event.currentTarget.isConnected) return;
      const project = currentRecord(event.currentTarget.dataset.jobDeliverableRecordPast);
      if (canRecordPastDelivery(project)) openEditor({ kind: 'delivery', deliveryJob: project, status: 'complete', recordPastDelivery: true });
    });
    root.querySelector('[data-job-deliverable-add]')?.addEventListener('click', event => {
      const project = currentRecord(event.currentTarget.dataset.jobDeliverableAdd);
      if (state.status === 'ready' && project?.id === state.selectedId && savedJobRecord(project, 'project')) {
        openEditor({ kind: 'delivery', deliveryJob: project });
      }
    });
    root.querySelectorAll('[data-job-deliverable-open], [data-job-deliverable-record-date]').forEach(button => button.addEventListener('click', () => {
      const record = currentRecord(button.dataset.jobDeliverableOpen || button.dataset.jobDeliverableRecordDate);
      const project = deliveryProject(record);
      if (state.status !== 'ready' || !project || project.id !== state.selectedId) return;
      openEditor({ record, deliveryJob: project, status: button.hasAttribute('data-job-deliverable-record-date') ? 'complete' : undefined });
    }));
    root.querySelector('[data-open-delivery-project]')?.addEventListener('click', event => {
      const record = currentRecord(event.currentTarget.dataset.openDeliveryProject);
      if (active() && state.status === 'ready' && state.section === 'deliverables' && record?.id === state.selectedId && deliveryProject(record)) {
        options.onOpenDeliveryProject?.(record);
      }
    });
    root.querySelector('[data-open-project-client]')?.addEventListener('click', event => {
      const contactId = event.currentTarget.dataset.openProjectClient;
      const record = currentRecord(state.selectedId);
      if (!active() || !event.currentTarget.isConnected || state.status !== 'ready' || state.section !== 'projects' ||
          !savedJobRecord(record, 'project') || record.clientContactId !== contactId || !linkedClient(record) ||
          !savedRecordIdPattern.test(contactId || '')) return;
      options.onOpenProjectClient?.(contactId, record);
    });
    root.querySelectorAll("[data-business-section]").forEach((button) => button.addEventListener("click", () => {
      if (!active()) return;
      if (options.onSectionChange) return options.onSectionChange(button.dataset.businessSection);
      if (profile.id === "occasionally-odd" && ["overview", "orders", "products", "production", "inventory", "customers", "channels", "shipping", "marketing", "finance", "analytics"].includes(button.dataset.businessSection)) return navigate(`business-${button.dataset.businessSection}`);
      state.section = button.dataset.businessSection; state.search = ""; state.filter = "all"; state.type = 'all'; state.page = 1; state.selectedId = ''; state.editor = null; state.error = ""; paint();
    }));
    root.querySelectorAll("[data-business-route]").forEach((button) => button.addEventListener("click", () => navigate(button.dataset.businessRoute)));
    root.querySelector('[data-log-completed-project]')?.addEventListener('click', () => openEditor({ kind: 'project', status: 'complete' }));
    root.querySelectorAll("[data-new-business-work]").forEach((button) => button.addEventListener("click", () => openEditor(showingDeliveryQueue() ? { kind: 'delivery' } : undefined)));
    root.querySelectorAll("[data-business-template]").forEach((button) => button.addEventListener("click", () => openEditor({ template: profile.templates.find((item) => item.id === button.dataset.businessTemplate) })));
    root.querySelectorAll('[data-template-email-open]').forEach(button => button.addEventListener('click', async () => {
      if (!active() || !state.canManage) return;
      const mount = root.querySelector('[data-template-email-mount]');
      const template = profile.templates.find(item => item.id === button.dataset.templateEmailOpen);
      if (!mount || !template) return;
      try {
        const { mountTemplateEmail } = await import('./template-email.js?v=phantom-live-20261226-446');
        if (active() && state.canManage && mount.isConnected) mountTemplateEmail(mount, template, { isActive: () => active() && state.canManage, navigate, returnFocus: button });
      } catch { if (active() && mount.isConnected) mount.textContent = 'Could not open the email composer. Try again.'; }
    }));
    root.querySelector('[data-open-saved-plan]')?.addEventListener('click', event => {
      const receipt = state.savedReceipt;
      if (!active() || !state.canManage || !receipt || receipt.identity !== identity() || receipt.businessId !== businessId || event.currentTarget.dataset.openSavedPlan !== receipt.id) return;
      const record = currentRecord(receipt.id);
      if (!record || record.kind !== receipt.kind || receipt.source === 'server' && record.version !== receipt.version) return;
      openEditor({ record });
    });
    root.querySelectorAll("[data-edit-record]").forEach((button) => button.addEventListener("click", () => { const record = currentRecord(button.dataset.editRecord); if (record) openEditor({ record }); }));
    root.querySelector('[data-reopen-project]')?.addEventListener('click', event => {
      if (!active() || !event.currentTarget.isConnected) return;
      const record = currentRecord(event.currentTarget.dataset.reopenProject);
      if (record?.id === state.selectedId && canReopenProject(record)) openEditor({ record, status: 'review' });
    });
    root.querySelector('[data-open-original-project-request]')?.addEventListener('click', event => {
      if (!active() || !event.currentTarget.isConnected) return;
      const submissionId = originalProjectRequest(currentRecord(state.selectedId));
      if (submissionId) options.onOpenProjectRequest({ submissionId });
    });
    root.querySelector('[data-draft-project-calendar]')?.addEventListener('click', event => {
      void draftProjectCalendar(event.currentTarget);
    });
    root.querySelector('[data-draft-project-quote]')?.addEventListener('click', event => {
      void draftProjectQuote(event.currentTarget);
    });
    root.querySelector('[data-draft-project-invoice]')?.addEventListener('click', event => {
      void draftProjectInvoice(event.currentTarget);
    });
    root.querySelectorAll("[data-business-prompt]").forEach((button) => button.addEventListener("click", () => {
      if (!active()) return;
      const prompt = profile.prompts[Number(button.dataset.businessPrompt)];
      if (options.onAsk) options.onAsk(prompt, { businessId, profile }); else navigate("phantomai");
    }));
    const close = root.querySelector('[data-business-cancel]');
    if (close && !close.dataset.businessBound) { close.dataset.businessBound = 'true'; close.addEventListener('click', () => {
      if (state.busy || state.editor?.clientCreationLocked) return;
      const invoiceDraft = state.editor?.invoiceProjectDraft;
      if ((invoiceDraft || state.editor?.mailProjectDraft) && state.editor.createAttempt) return;
      const editorId = state.editor?.id;
      const deliveryJobId = state.editor?.deliveryJobId;
      const recordPastDelivery = state.editor?.recordPastDelivery;
      if (sourceProjectDraftCurrent(invoiceDraft) && invoiceDraft.onCancel()) return;
      state.editor = null; paint();
      if (state.section === "gear") focusGearAction(editorId);
      else if (recordPastDelivery) {
        const detail = root.querySelector(`[data-business-record-detail="${CSS.escape(deliveryJobId)}"]`);
        const control = detail?.querySelector('[data-job-deliverable-record-past], [data-job-deliverable-add]');
        const projectRow = root.querySelector(`[data-select-business-record="${CSS.escape(state.selectedId)}"]`);
        (control || projectRow)?.focus({ preventScroll: true });
      }
      else if (deliveryJobId) {
        const control = editorId ? [...root.querySelectorAll('[data-job-deliverable-open]')].find(node => node.dataset.jobDeliverableOpen === editorId)
          : root.querySelector('[data-job-deliverable-add]');
        control?.focus({ preventScroll: true });
      }
      else [...root.querySelectorAll('[data-select-business-record]')].find(button => button.dataset.selectBusinessRecord === state.selectedId)?.focus();
    }); }
    root.querySelector("[data-business-retry]")?.addEventListener("click", refresh);
    root.querySelector('[data-business-filter]')?.addEventListener('change', async event => {
      if (!active()) return;
      state.filter = event.currentTarget.value;
      if (state.filter === deliveryQueueFilter && chicagoShotsSavedJobs && state.section === 'deliverables') {
        state.type = 'delivery';
        deliveryWindow = chicagoShotsDeliveryWindow();
      }
      state.page = 1;
      if (showingUnbilledWork()) {
        state.type = 'all';
        await refresh({ refreshSummary: false });
      } else if (state.status === 'error' && !state.records.length) {
        await refresh({ refreshSummary: false });
      } else paint();
      if (active()) root.querySelector('[data-business-filter]')?.focus();
    });
    root.querySelector('[data-business-type]')?.addEventListener('change', event => {
      if (!active()) return;
      state.type = event.currentTarget.value;
      if (showingDeliveryQueue() && state.type !== 'delivery') state.filter = 'all';
      state.page = 1;
      paint();
      root.querySelector('[data-business-type]')?.focus();
    });
    root.querySelectorAll('[data-select-business-record]').forEach(button => button.addEventListener('click', () => {
      if (!active() || !currentRecord(button.dataset.selectBusinessRecord)) return;
      if (linkedProjectUnavailable) state.notice = '';
      linkedProjectUnavailable = false;
      state.selectedId = button.dataset.selectBusinessRecord;
      paint();
      [...root.querySelectorAll('[data-select-business-record]')].find(node => node.dataset.selectBusinessRecord === state.selectedId)?.focus({ preventScroll: true });
    }));
    root.querySelectorAll('[data-business-page]').forEach(button => button.addEventListener('click', () => { if (!active()) return; state.page = Math.max(1, state.page + (button.dataset.businessPage === 'next' ? 1 : -1)); state.selectedId = ''; paint(); root.querySelector(`[data-business-page="${button.dataset.businessPage}"]`)?.focus({preventScroll:true}); }));
    root.querySelectorAll('[data-business-disclosure]').forEach(details => details.addEventListener('toggle', () => { if (active() && details.isConnected) disclosures.set(details.dataset.businessDisclosure, details.open); }));
    root.querySelector("[data-business-search]")?.addEventListener("input", (event) => {
      if (!active()) return; state.search = event.target.value; state.page = 1; const cursor = event.target.selectionStart; paint();
      const input = root.querySelector("[data-business-search]"); input?.focus(); input?.setSelectionRange(cursor, cursor);
    });
    root.querySelectorAll("[data-advance-record]").forEach((button) => button.addEventListener("click", async () => {
      const record = currentRecord(button.dataset.advanceRecord);
      if (!record || state.busy || !active()) return;
      const flow = profile.workflows.find((item) => item.kind === record.kind);
      const status = flow?.stages[flow.stages.indexOf(record.status) + 1];
      if (!status) return;
      if (chicagoShots && status === 'complete' && (record.kind === 'project' || chicagoShotsSavedJobs && record.kind === 'delivery' && record.projectId)) {
        openEditor({ record, status });
        return;
      }
      state.busy = true; state.error = ""; paint();
      try { await save({ kind: record.kind, title: record.title, status, customer: record.customer, due: record.due, notes: record.notes, metadata: record.metadata }, record.id); }
      catch (error) { if (active()) state.error = error.message; }
      finally { state.busy = false; paint(); }
    }));
    const form = root.querySelector("[data-business-editor]");
    const clientPicker = form?.elements.namedItem('clientContactId');
    const addClient = form?.querySelector('[data-job-client-add]');
    if (addClient) addClient.disabled = !canCreateProjectClient(state.editor) || clientStatus === 'loading';
    if (!state.editor?.createAttempt) {
      if (clientPicker) paintClientPicker(clientPicker);
      if (form) syncDeliveryEditor(form);
    }
    if (form?.dataset.businessBound) clientCreateController?.sync();
    if (form && !form.dataset.businessBound) {
      const formError = form.querySelector('[data-business-form-error]');
      const reloadRecord = form.querySelector('[data-business-reload-record]');
      const submit = form.querySelector('[type="submit"]');
      const customerInput = form.elements.namedItem('customer');
      const clientEditor = state.editor;
      const jobClientSlot = form.querySelector('[data-job-client-slot]');
      let clientCreationOpen = false;
      clientCreateController?.destroy();
      clientCreateController = jobClientSlot && mountProjectClientCreate(jobClientSlot, {
        suggested: clientEditor.invoiceProjectDraft?.billedClient,
        isCurrent: () => clientEditor === state.editor && canCreateProjectClient(clientEditor) && !state.busy,
        save: (attempt, signal) => createJobClient(attempt, { signal }),
        onState({ open, locked }) {
          clientCreationOpen = open;
          clientEditor.clientCreationLocked = locked;
          submit.disabled = open || state.busy;
          if (close) close.disabled = locked || state.busy;
        },
        onSaved(contact) {
          clientDirectory.set(contact.id, { name: contact.name, company: contact.organization, email: contact.email });
          clientStatus = 'ready';
          paintClientPicker(clientPicker);
          clientPicker.value = contact.id;
          clientPicker.dataset.changed = 'true';
          if (customerInput && !customerInput.value.trim()) customerInput.value = contact.name;
          clientPicker.focus({ preventScroll: true });
        },
        onExisting: () => void loadProjectClients(),
      });
      let generatedClientLabel = null;
      let previousCustomerLabel = customerInput?.value || "";
      form.querySelector('[data-invoice-project-client-retry]')?.addEventListener('click', () => {
        if (!sourceProjectDraftCurrent(state.editor?.invoiceProjectDraft) || state.editor.createAttempt) return;
        void loadProjectClients();
        if (clientPicker) paintClientPicker(clientPicker);
      });
      clientPicker?.addEventListener('change', () => {
        clientPicker.dataset.changed = 'true';
        if (!customerInput) return;
        if (customerInput.value !== generatedClientLabel) previousCustomerLabel = customerInput.value;
        const contact = clientDirectory.get(clientPicker.value);
        const changingClient = clientPicker.value !== (state.editor?.clientContactId || '');
        if (contact && changingClient) {
          generatedClientLabel = contact.name.slice(0, 180);
          customerInput.value = generatedClientLabel;
        } else if (customerInput.value === generatedClientLabel) {
          customerInput.value = previousCustomerLabel;
          generatedClientLabel = null;
        }
      });
      reloadRecord?.addEventListener('click', async () => {
        const editor = state.editor;
        if (!active() || !editor?.id || state.busy || form.dataset.needsReload !== 'true') return;
        state.busy = true;
        reloadRecord.disabled = true;
        try { await refresh({ refreshSummary: false }); }
        finally {
          state.busy = false;
          if (reloadRecord.isConnected) reloadRecord.disabled = false;
        }
        if (!active() || state.editor !== editor) return;
        const record = state.status === 'ready' ? currentRecord(editor.id) : null;
        const project = editor.deliveryJobId ? deliveryProject(record) : null;
        if (record && (!editor.deliveryJobId || project?.id === editor.deliveryJobId)) openEditor({ record, deliveryJob: project });
        else formError.textContent = 'The current saved record could not be loaded in this project.';
      });
      form.elements.namedItem('kind')?.addEventListener('change', event => {
        for (const field of form.querySelectorAll('[data-project-field]')) field.hidden = event.target.value !== 'project';
        if (event.target.value === 'project' && chicagoShots && remote && clientStatus !== 'ready') void loadProjectClients();
        syncDeliveryEditor(form);
      });
      form.elements.namedItem('projectId')?.addEventListener('change', () => syncDeliveryEditor(form));
      form.elements.namedItem('deliveryStatus')?.addEventListener('change', () => syncDeliveryEditor(form));
      form.dataset.businessBound = 'true'; form.addEventListener("submit", async (event) => {
      event.preventDefault(); if (!active() || state.busy || clientCreationOpen || !state.editor || form.dataset.needsReload === 'true') return;
      formError.textContent = "";
      const editor = state.editor;
      if (editor.eventProjectDraft && (!editor.eventProjectDraft.isCurrent() || !canManageActiveOrg())) {
        formError.textContent = 'Reopen the project draft from the current ChicagoShots Calendar.';
        return;
      }
      const invoiceDraft = editor.invoiceProjectDraft;
      const mailDraft = editor.mailProjectDraft;
      if (mailDraft && !mailProjectDraftCurrent(mailDraft)) {
        formError.textContent = 'Reopen the job draft from the current ChicagoShots Inbox.';
        return;
      }
      const retryingCreate = Boolean(editor.createAttempt);
      if (invoiceDraft && !sourceProjectDraftCurrent(invoiceDraft)) {
        formError.textContent = 'Reopen the completed work editor from the current ChicagoShots invoice.';
        return;
      }
      if (editor.recordPastDelivery && (!canManageActiveOrg() || projectActionsSuspended ||
          !retryingCreate && !canRecordPastDelivery(currentRecord(editor.deliveryJobId)))) {
        formError.textContent = 'Reopen this delivery from the current completed ChicagoShots job.';
        return;
      }
      if (invoiceDraft?.clientContactId && !retryingCreate &&
          (clientStatus !== 'ready' || !clientDirectory.has(invoiceDraft.clientContactId))) {
        formError.textContent = 'Check the invoice’s saved CRM contact before saving this job.';
        return;
      }
      let item = editor.createAttempt || readWorkEditorItem(form, editor, formError);
      if (!item) return;
      if (!retryingCreate && !editor.id && (editor.eventProjectDraft || invoiceDraft || mailDraft || (item.kind === 'delivery' && item.projectId))) {
        const validation = validateBusinessWorkItem(profile, item);
        if (validation) { formError.textContent = validation; return; }
        editor.createAttempt = item = Object.freeze({ ...item, requestId: crypto.randomUUID() });
        lockRecordCreate(form, true);
      }
      if ((invoiceDraft || mailDraft) && close) close.disabled = true;
      state.busy = true; submit.disabled = true; submit.textContent = "Saving…";
      try {
        const saved = await save(item, editor.id, editor.version);
        if (active() && invoiceDraft && saved) await returnSavedJobToInvoice(invoiceDraft, saved, item);
        else if (active() && retryingCreate) await refresh({ refreshSummary: false });
        state.busy = false;
        if (active()) {
          paint();
          if (state.section === "gear") focusGearAction(state.selectedId);
          else if (editor.deliveryJobId) {
            [...root.querySelectorAll('[data-job-deliverable-open]')].find(node =>
              node.dataset.jobDeliverableOpen === state.savedReceipt?.id)?.focus({ preventScroll: true });
          }
        }
      }
      catch (error) {
        if (active()) {
          if (editor.createAttempt && [400, 404].includes(error.status) && (!invoiceDraft || !retryingCreate)) {
            editor.createAttempt = null;
            lockRecordCreate(form, false);
            if (clientPicker) paintClientPicker(clientPicker);
            if (invoiceDraft?.clientContactId && error.status === 404) void loadProjectClients();
          }
          if (reloadRecord && error.code === 'BUSINESS_RECORD_CONFLICT') {
            form.dataset.needsReload = 'true';
            formError.textContent = editor.kind === 'delivery'
              ? 'This deliverable changed. Reload it to review the saved details.'
              : "This job changed. Reloading the saved job discards the unsaved changes in this editor.";
            reloadRecord.closest('[data-business-reload-record-slot]').hidden = false;
            reloadRecord.focus();
          } else formError.textContent = editor.createAttempt && (!error.status || error.status >= 500)
            ? 'The save could not be confirmed. Retry the original save to check it.'
            : error.message;
        }
      }
      finally {
        state.busy = false;
        if (submit.isConnected) {
          submit.disabled = form.dataset.needsReload === 'true';
          submit.textContent = editor.createAttempt ? 'Retry original save' : invoiceDraft || mailDraft ? 'Save job' : editor.recordPastDelivery ? 'Save delivery' : 'Save';
          if (invoiceDraft || mailDraft) {
            if (close) close.disabled = Boolean(editor.createAttempt);
            if (!editor.createAttempt && clientPicker) paintClientPicker(clientPicker);
          }
        }
      }
    }); }
  }
  paint();
  globalThis.window?.addEventListener?.('pf:business-switch-start', suspendProjectActions);
  globalThis.window?.addEventListener?.('pf:business-switch-failed', restoreSummary);
  globalThis.window?.addEventListener?.('pf:session-change', invalidate);
  globalThis.window?.addEventListener?.('pagehide', invalidate);
  if (globalThis.MutationObserver && root.ownerDocument?.body) {
    mountObserver = new MutationObserver(() => {
      if (!state.disposed && (root.isConnected === false || !root.querySelector('[data-business-hub]'))) { state.disposed = true; state.disposeChildren(); }
    });
    mountObserver.observe(root.ownerDocument.body, { childList: true, subtree: true });
  }
  if (remote && needsWorkspaceRecords(state.section)) void refresh({ refreshSummary: false });
  if (remote && chicagoShots && section === 'projects') void loadProjectClients();
  return { dispose() { state.disposed = true; state.disposeChildren(); }, refresh };
}
