import { store, ctx, session, currentWs, uid, pushActivity } from "./store.js?v=phantom-live-20261203-280";
import { getBusinessProfile } from "./business-profiles.js?v=phantom-live-20261203-280";
import { workPriority, compareWorkPriority } from "./business-priorities.js?v=phantom-live-20261203-280";
import { renderWebsiteSourceSettings } from "./website-source-settings.js?v=phantom-live-20261203-280";
import { renderWorkspaceIntakeSettings } from "./workspace-intake-settings.js?v=phantom-live-20261203-280";
import { renderChannelReadiness } from "./channel-readiness.js?v=phantom-live-20261203-280";
import { renderWorkspacePulse } from "./workspace-pulse.js?v=phantom-live-20261203-280";
import { renderIntakeWorkflows } from "./intake-workflows.js?v=phantom-live-20261203-280";
import { focusBusinessConnection } from "./business-connection-focus.js?v=phantom-live-20261203-280";
import { renderCustomRecordsSummary } from "./custom-records-workspace.js?v=phantom-live-20261203-280";

const mounted = new WeakMap();
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const titleCase = (value) => String(value || "draft").replace(/-/g, " ").replace(/^./, (char) => char.toUpperCase());
const endpoint = "/api/business-workspaces/records";
const scoped = (list, businessId) => (Array.isArray(list) ? list : []).filter((record) => record && record.ws === businessId);
const recordScope = (record) => record?.businessId || record?.tenantId || record?.ws;
const dateLabel = (value) => {
  if (!value) return "No due date";
  const date = new Date(`${String(value).slice(0, 10)}T12:00:00`);
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "No due date";
};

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

async function request(businessId, path = "", method = "GET", body) {
  const response = await fetch(`${endpoint}${path}`, {
    method, headers: requestHeaders(businessId), signal: AbortSignal.timeout(20_000),
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok === false) throw new Error(typeof payload.error === "string" ? payload.error.replace(/_/g, " ") : `The workspace could not be updated (${response.status}).`);
  if (payload.tenant_id !== businessId) throw new Error("Business changed. Refresh this workspace before continuing.");
  return payload;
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
  const state = {
    businessId, disposed: false, section: String(options.section || "overview").replace(/^business-/, ""),
    status: remote && String(options.section || "overview").replace(/^business-/, "") !== "channels" ? "loading" : "ready", records: remote ? [] : scoped(store.state.businessWorkItems, businessId),
    canManage: !remote && canManageLocalBusiness(ctx.session), search: "", filter: "all", focus: "all", error: "", notice: "", busy: false, editor: null,
  };
  mounted.set(root, state);
  let intakeController = null, websiteController = null, channelController = null;
  let customSummaryController = null, customSummaryRoot = null, mountObserver = null;
  let pulseController = null, pulseRoot = null;
  let workflowController = null, workflowRoot = null;
  let websiteSelectionFocused = false, intakeSelectionFocused = false;
  state.disposeChildren = () => { workflowController?.destroy(); pulseController?.destroy(); channelController?.destroy(); websiteController?.destroy(); intakeController?.destroy(); customSummaryController?.destroy(); mountObserver?.disconnect(); globalThis.window?.removeEventListener?.('pf:business-switch-failed', restoreSummary); };
  const active = () => !state.disposed && mounted.get(root) === state && currentWs() === businessId;
  const currentRecord = (id) => state.records.find((record) => record.id === id && recordScope(record) === businessId);
  const navigate = (route) => { if (active()) options.navigate?.(route); };
  const notify = (message) => { state.notice = message; options.notify?.(profile.name, message); };
  function mountWorkflows(slot) {
    workflowController?.destroy(); workflowRoot = slot;
    workflowController = renderIntakeWorkflows(slot, { getTenant: () => currentWs(), getToken: () => session.token?.() || '', getSessionId: () => ctx.session?.sessionId || '',
      getIdentity: () => JSON.stringify([session.token?.() || '', ctx.session?.sessionId || '', ctx.session?.userId || '']), isActive: active,
      onOpenIntake: openIntake, onChanged: () => { if (active()) void pulseController?.refreshWorkflows?.(); },
      initialWorkflowFocus: options.initialWorkflowFocus, isWorkflowFocusCurrent: () => active() && (options.isWorkflowFocusCurrent?.() ?? true) });
  }
  function openWorkflow(ref) {
    if (!active()) return false;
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
    intakeController = renderWorkspaceIntakeSettings(slot, { getTenant: () => currentWs(), getToken: () => session.token?.() || '', getSessionId: () => ctx.session?.sessionId || '' });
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
    if (state.section === "channels") return Promise.all([channelController?.refresh(), websiteController?.refresh(), intakeController?.refresh()]);
    state.status = "loading"; state.error = ""; paint();
    try {
      const payload = await request(businessId);
      if (!active()) return;
      const records = Array.isArray(payload.records) ? payload.records : [];
      if (records.some((record) => recordScope(record) !== businessId)) throw new Error("A response did not match this business. Nothing from that response was loaded.");
      state.records = records; state.canManage = payload.canManage === true; state.status = "ready";
    } catch (error) {
      if (!active()) return;
      state.records = []; state.status = "error"; state.error = error.message || "Workspace records could not load.";
    }
    paint();
    if (refreshSummary) { void customSummaryController?.refresh(); void pulseController?.refresh(); }
  }

  async function save(item, existingId = "", expectedVersion) {
    if (!active()) throw new Error("The active business changed. Reopen this work in its own workspace.");
    if (!state.canManage) throw new Error("Your role can view this workspace. Ask a business administrator to make changes.");
    const validation = validateBusinessWorkItem(profile, item);
    if (validation) throw new Error(validation);
    if (existingId && !currentRecord(existingId)) throw new Error("This record is not in the active business.");
    let saved;
    if (remote) {
      const readRecord = expectedVersion === undefined ? currentRecord(existingId) : { version: expectedVersion };
      const payload = await request(businessId, existingId ? `/${encodeURIComponent(existingId)}` : "", existingId ? "PATCH" : "POST", existingId ? businessRecordPatch(item, readRecord) : item);
      if (!active()) return;
      saved = payload.record;
      if (!saved || recordScope(saved) !== businessId) throw new Error("The saved record did not match the active business.");
    } else {
      const now = new Date().toISOString();
      saved = { ...item, id: existingId || uid("business-work"), ws: businessId, businessId, createdAt: currentRecord(existingId)?.createdAt || now, updatedAt: now, localDraft: true };
      store.state.businessWorkItems = [saved, ...(store.state.businessWorkItems || []).filter((record) => !(record.id === saved.id && record.ws === businessId))];
      pushActivity(profile.name, `${existingId ? "Updated" : "Created"} ${saved.title}.`, businessId);
      store.save();
    }
    if (!active()) return;
    state.records = [saved, ...state.records.filter((record) => record.id !== saved.id)];
    state.editor = null;
    notify(`${existingId ? "Updated" : "Saved"} in ${profile.name}${remote ? "." : " as a local draft."}`);
  }

  function openEditor({ kind, template, record } = {}) {
    if (!active() || !state.canManage) return;
    state.editor = record ? { ...record, metadata: { ...record.metadata } } : {
      kind: kind || template?.kind || sectionKinds(state.section, profile)[0], title: template?.title || "", status: "draft", customer: "", due: "", notes: template?.notes || "",
      metadata: { templateId: template?.id || "", checklist: template?.checklist || [], channel: "", ...(profile.id === "occasionally-odd" ? { quantity: 1 } : {}), ...(template?.id === "special-freebie" ? { isFreebie: true } : {}) },
    };
    state.error = ""; paint();
    root.querySelector("[data-business-editor] input[name=title]")?.focus();
  }

  function matchesFocus(record) {
    if (state.focus === "all") return true;
    if (["project", "automation", "shoot", "order"].includes(state.focus)) return workPriority(record).open && record.kind === state.focus;
    if (state.focus === "editing") return record.status === "editing";
    if (state.focus === "production") return ["production", "quality-check"].includes(record.status);
    return workPriority(record)[state.focus];
  }
  function visibleRecords() {
    const kinds = sectionKinds(state.section, profile);
    return state.records.filter((record) => recordScope(record) === businessId && kinds.includes(record.kind))
      .filter((record) => state.section !== "overview" || (!['complete', 'retired'].includes(record.status) && record.kind !== 'gear'))
      .filter((record) => state.filter === "all" || (state.filter === "open" ? !["complete", "ready"].includes(record.status) : record.status === state.filter))
      .filter((record) => state.section !== "overview" || matchesFocus(record))
      .filter((record) => `${record.title} ${record.customer || ""} ${record.notes || ""}`.toLowerCase().includes(state.search.toLowerCase()))
      .sort((a, b) => {
        if (state.section !== "overview") return 0;
        return compareWorkPriority(a, b);
      });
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
        ? [["Open bookings", open.filter((record) => record.kind === "shoot").length, "Shoot plans not completed"], ["In editing", records.filter((record) => record.status === "editing").length, "Edits and projects"], ["Needs review", review.length, "Waiting for feedback"], ["Overdue", overdue.length, "Past their target date"]]
        : [["Active projects", open.filter((record) => record.kind === "project").length, "Not completed"], ["Automation plans", open.filter((record) => record.kind === "automation").length, "Saved plans"], ["Needs review", review.length, "Waiting for review"], ["Overdue", overdue.length, "Past their target date"]];
    return `<div class="business-metrics">${metrics.map((values, index) => metric(...values, index === 2 ? "review" : index === 3 ? "overdue" : profile.id === "client-chicagoshots" ? index === 0 ? "shoot" : "editing" : profile.id === "occasionally-odd" ? index === 0 ? "order" : "production" : index === 0 ? "project" : "automation")).join("")}</div>`;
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

  function workList() {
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
    return `<section class="business-panel"><div class="business-panel-heading"><h1>Templates</h1></div><div class="business-template-grid">${profile.templates.map((item) => `<article class="business-template-card"><h3>${esc(item.title)}</h3><p>${esc(item.description)}</p><ul>${item.checklist.map((step) => `<li>${esc(step)}</li>`).join("")}</ul><button type="button" class="business-text-button" data-business-template="${esc(item.id)}" ${!state.canManage || state.status !== "ready" ? "disabled" : ""}>Use template <span aria-hidden="true">↗</span></button></article>`).join("") || '<p class="business-muted">No templates configured.</p>'}</div></section>`;
  }

  function calendarView() {
    if (state.status !== "ready") return workList();
    const dated = visibleRecords().filter((record) => record.due).sort((a, b) => a.due.localeCompare(b.due));
    const unscheduled = visibleRecords().filter((record) => !record.due && record.status !== "complete");
    return `<section class="business-panel business-calendar"><div class="business-panel-heading"><h1>Calendar</h1><button type="button" class="business-button business-button-primary" data-new-business-work ${state.canManage ? "" : "disabled"}>+ Shoot plan</button></div>${dated.length ? `<div class="business-agenda">${dated.map((record) => `<article class="business-agenda-row"><time datetime="${esc(record.due)}">${esc(dateLabel(record.due))}</time><div><strong>${esc(record.title)}</strong><p>${esc(record.customer || "Client not assigned")} · ${esc(titleCase(record.kind))}</p></div><span>${esc(titleCase(record.status))}</span><button type="button" class="business-button" data-edit-record="${esc(record.id)}" ${state.canManage ? "" : "disabled"}>Open plan</button></article>`).join("")}</div>` : '<div class="business-empty"><h3>No scheduled work</h3><p>Add a shoot plan or give a project a target date.</p></div>'}${unscheduled.length ? `<p class="business-muted">${unscheduled.length} open ${unscheduled.length === 1 ? "plan needs" : "plans need"} a date.</p>` : ""}<p class="business-muted business-calendar-source">Saved bookings and project deadlines. External calendars are managed in <button type="button" class="business-text-button" data-business-route="settings">Connections</button>.</p></section>`;
  }

  function assetsView() {
    const assets = scoped(store.state.media, businessId);
    return `<section class="business-panel"><div class="business-panel-heading"><h1>Files</h1><button type="button" class="business-button" data-business-route="content">Open library →</button></div>${assets.length ? `<div class="business-work-grid">${assets.slice(0, 12).map((asset) => `<article class="business-asset-card"><span class="business-asset-symbol" aria-hidden="true">▧</span><div><h3>${esc(asset.title || asset.name || "Untitled asset")}</h3><p>${esc(asset.type || asset.kind || "Media asset")}</p></div><button type="button" class="business-text-button" data-business-route="content">Open library</button></article>`).join("")}</div>` : '<div class="business-empty"><h3>No files yet</h3><p>Open the library to upload files or view connected assets.</p></div>'}</section>`;
  }

  function channelsView() {
    return `<section class="business-panel"><div class="business-panel-heading"><h1>Channels</h1><button type="button" class="business-button" data-business-route="settings">Manage connections →</button></div>${profile.channels.length ? `<details class="business-channel-shortcuts"><summary>Workspace shortcuts</summary><div class="business-channel-grid">${profile.channels.map((channel) => `<article class="business-channel-card"><span class="business-channel-icon" aria-hidden="true">${esc(channel.name.slice(0, 1))}</span><div><h3>${esc(channel.name)}</h3><p>${esc(channel.detail)}</p></div><button type="button" class="business-button business-button-small" data-business-route="${esc(channel.route)}">Open →</button></article>`).join("")}</div></details>` : ''}${profile.supportEmail ? `<div class="business-support"><span>Customer contact</span><a href="mailto:${esc(profile.supportEmail)}">${esc(profile.supportEmail)}</a></div>` : ""}</section>${remote ? '<div data-intake-workflows-mount></div><div data-channel-readiness-mount></div><div data-website-source-mount></div><div data-workspace-intake-settings></div>' : '<p class="business-muted">Sign in to check connections and manage this workspace’s website and contact form.</p>'}`;
  }

  function editorView() {
    const item = state.editor;
    if (!item) return "";
    const metadata = item.metadata || {};
    const isOdd = profile.id === "occasionally-odd";
    const flow = profile.workflows.find((workflow) => workflow.kind === item.kind);
    return `<section class="business-editor business-panel" aria-labelledby="business-editor-heading"><div class="business-panel-heading"><div><p class="business-eyebrow">${item.id ? "Edit" : "New draft"} · ${esc(profile.name)}</p><h2 id="business-editor-heading">${esc(item.id ? item.title : flow?.label || "New work")}</h2></div><button type="button" class="business-button business-button-subtle" data-business-cancel>Close</button></div><form data-business-editor>
      <div class="business-form-grid"><label class="business-form-wide">Title<input name="title" required maxlength="180" value="${esc(item.title)}" placeholder="${esc(isOdd ? "Custom autumn porch sign" : profile.id === "client-chicagoshots" ? "Team media-day shoot" : "Client website launch")}"></label>
      <label>Workflow<select name="kind" ${item.id ? "disabled" : ""}>${profile.workflows.map((workflow) => `<option value="${esc(workflow.kind)}" ${item.kind === workflow.kind ? "selected" : ""}>${esc(workflow.label)}</option>`).join("")}</select></label><label>${esc(profile.nouns.customer)}<input name="customer" maxlength="180" value="${esc(item.customer)}" placeholder="Optional"></label>
      <label>Target date<input name="due" type="date" value="${esc(String(item.due || "").slice(0, 10))}"></label><label>Channel / delivery destination<input name="channel" maxlength="120" value="${esc(metadata.channel)}" placeholder="Optional"></label>
      ${profile.id === "client-chicagoshots" && item.kind === "gear" ? `<label>Equipment status<select name="gearStatus">${flow.stages.map((status) => `<option value="${esc(status)}" ${item.status === status ? "selected" : ""}>${esc(titleCase(status))}</option>`).join("")}</select></label><label>Asset tag / serial reference<input name="assetTag" maxlength="120" value="${esc(metadata.assetTag)}"></label><label>Storage / shoot location<input name="location" maxlength="180" value="${esc(metadata.location)}"></label><label>Assigned to<input name="checkoutTo" maxlength="180" value="${esc(metadata.checkoutTo)}"></label>` : ""}
      ${isOdd ? `<label>Quantity<input name="quantity" type="number" min="1" max="100000" step="1" value="${esc(metadata.quantity || 1)}"></label><label>Design rights<select name="rightsStatus"><option value="">Choose when relevant</option><option value="original" ${metadata.rightsStatus === "original" ? "selected" : ""}>Original design / permission not required</option><option value="pending" ${metadata.rightsStatus === "pending" ? "selected" : ""}>Permission required · pending</option><option value="authorized" ${metadata.rightsStatus === "authorized" ? "selected" : ""}>Written authorization held</option></select></label><label class="business-form-wide">Authorization reference<input name="rightsReference" maxlength="500" value="${esc(metadata.rightsReference)}" placeholder="Agreement reference, approved use, and expiry — never credentials"></label>` : ""}
      <label class="business-form-wide">Brief & notes<textarea name="notes" rows="7" maxlength="6000" placeholder="Requirements, deliverables, milestones, and review notes">${esc(item.notes)}</textarea></label>
      ${metadata.checklist?.length ? `<fieldset class="business-form-wide business-checklist"><legend>Template checklist</legend>${metadata.checklist.map((step) => `<div>○ ${esc(step)}</div>`).join("")}</fieldset>` : ""}</div>
      <div class="business-form-footer"><p>${remote ? `Saved to ${esc(profile.name)}.` : "Saved as a local draft in this browser."}</p><button type="submit" class="business-button business-button-primary" ${state.busy ? "disabled" : ""}>${state.busy ? "Saving…" : "Save"}</button></div><p class="business-form-error" role="alert" data-business-form-error></p>
    </form></section>`;
  }

  function paint() {
    const retainWorkflow = workflowRoot && workflowController?.active();
    if (!active()) return;
    channelController?.destroy(); channelController = null;
    websiteController?.destroy(); websiteController = null;
    intakeController?.destroy(); intakeController = null;
    if (state.section !== "overview" || !remote) { customSummaryController?.destroy(); customSummaryController = null; customSummaryRoot = null; }
    root.innerHTML = `<div class="business-hub business-${esc(profile.id)}" data-business-hub="${esc(businessId)}" aria-busy="${state.status === "loading"}">
      ${state.error ? `<div class="business-alert" role="alert">${esc(state.error)}</div>` : ""}${state.notice ? `<div class="business-notice" role="status">${esc(state.notice)}</div>` : ""}
      ${state.section !== "channels" && state.status === "ready" && !state.canManage ? '<div class="business-notice">View-only access. Your business administrator manages records.</div>' : ""}
      ${editorView()}
      ${state.section === "overview" ? `<div class="business-page-heading"><h1>${profile.id === "client-chicagoshots" ? "Studio desk" : profile.id === "occasionally-odd" ? "Workroom" : "Project desk"}</h1><p class="business-muted">${profile.id === "client-chicagoshots" ? "Shoots, edits, and client handoffs — in priority order." : "Deadlines, reviews, and the next steps for your saved work."}</p></div>${remote ? '<div data-workspace-pulse-mount></div><div data-intake-workflows-mount></div>' : ''}${metrics()}${focusView()}${remote ? '<div data-custom-records-summary></div>' : ''}${workList()}` : state.section === "calendar" ? calendarView() : state.section === "templates" ? templatesView() : state.section === "assets" ? assetsView() : state.section === "channels" ? channelsView() : workList()}
    </div>`;
    bind();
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

  function bind() {
    root.querySelectorAll("[data-business-focus]").forEach((button) => button.addEventListener("click", () => {
      if (!active()) return;
      state.focus = button.dataset.businessFocus; state.search = ""; state.filter = "all"; paint();
      root.querySelector(`${button.classList.contains("business-metric") ? ".business-metric" : ".business-focus button"}[data-business-focus="${state.focus}"]`)?.focus();
    }));
    root.querySelectorAll("[data-business-section]").forEach((button) => button.addEventListener("click", () => {
      if (!active()) return;
      if (options.onSectionChange) return options.onSectionChange(button.dataset.businessSection);
      if (profile.id === "occasionally-odd" && ["overview", "orders", "products", "production", "inventory", "customers", "channels", "shipping", "marketing", "finance", "analytics"].includes(button.dataset.businessSection)) return navigate(`business-${button.dataset.businessSection}`);
      state.section = button.dataset.businessSection; state.search = ""; state.filter = "all"; state.editor = null; state.error = ""; paint();
    }));
    root.querySelectorAll("[data-business-route]").forEach((button) => button.addEventListener("click", () => navigate(button.dataset.businessRoute)));
    root.querySelectorAll("[data-new-business-work]").forEach((button) => button.addEventListener("click", () => openEditor()));
    root.querySelectorAll("[data-business-template]").forEach((button) => button.addEventListener("click", () => openEditor({ template: profile.templates.find((item) => item.id === button.dataset.businessTemplate) })));
    root.querySelectorAll("[data-edit-record]").forEach((button) => button.addEventListener("click", () => { const record = currentRecord(button.dataset.editRecord); if (record) openEditor({ record }); }));
    root.querySelectorAll("[data-business-prompt]").forEach((button) => button.addEventListener("click", () => {
      if (!active()) return;
      const prompt = profile.prompts[Number(button.dataset.businessPrompt)];
      if (options.onAsk) options.onAsk(prompt, { businessId, profile }); else navigate("phantomai");
    }));
    root.querySelector("[data-business-cancel]")?.addEventListener("click", () => { state.editor = null; paint(); });
    root.querySelector("[data-business-retry]")?.addEventListener("click", refresh);
    root.querySelector("[data-business-filter]")?.addEventListener("change", (event) => { state.filter = event.target.value; paint(); });
    root.querySelector("[data-business-search]")?.addEventListener("input", (event) => {
      state.search = event.target.value; const cursor = event.target.selectionStart; paint();
      const input = root.querySelector("[data-business-search]"); input?.focus(); input?.setSelectionRange(cursor, cursor);
    });
    root.querySelectorAll("[data-advance-record]").forEach((button) => button.addEventListener("click", async () => {
      const record = currentRecord(button.dataset.advanceRecord);
      if (!record || state.busy || !active()) return;
      const flow = profile.workflows.find((item) => item.kind === record.kind);
      const status = flow?.stages[flow.stages.indexOf(record.status) + 1];
      if (!status) return;
      state.busy = true; state.error = ""; paint();
      try { await save({ kind: record.kind, title: record.title, status, customer: record.customer, due: record.due, notes: record.notes, metadata: record.metadata }, record.id); }
      catch (error) { if (active()) state.error = error.message; }
      finally { state.busy = false; paint(); }
    }));
    const form = root.querySelector("[data-business-editor]");
    form?.addEventListener("submit", async (event) => {
      event.preventDefault(); if (!active() || state.busy || !state.editor) return;
      const data = new FormData(form); const editor = state.editor;
      const item = {
        kind: editor.id ? editor.kind : String(data.get("kind") || ""), title: String(data.get("title") || "").trim(), status: editor.status || "draft", customer: String(data.get("customer") || "").trim(), due: String(data.get("due") || ""), notes: String(data.get("notes") || "").trim(),
        metadata: { ...editor.metadata, channel: String(data.get("channel") || "").trim(), ...(profile.id === "occasionally-odd" ? { quantity: Number(data.get("quantity") || 1), rightsStatus: String(data.get("rightsStatus") || ""), rightsReference: String(data.get("rightsReference") || "").trim() } : {}) },
      };
      if (profile.id === "client-chicagoshots" && item.kind === "gear") {
        item.status = String(data.get("gearStatus") || editor.status || "draft");
        for (const key of ["assetTag", "location", "checkoutTo"]) item.metadata[key] = String(data.get(key) || "").trim();
      }
      if (!item.metadata.rightsStatus) delete item.metadata.rightsStatus;
      state.busy = true; const submit = form.querySelector('[type="submit"]'); submit.disabled = true; submit.textContent = "Saving…";
      try { await save(item, editor.id, editor.version); state.busy = false; if (active()) paint(); }
      catch (error) { if (active()) form.querySelector("[data-business-form-error]").textContent = error.message; }
      finally { state.busy = false; if (submit.isConnected) { submit.disabled = false; submit.textContent = "Save"; } }
    });
  }
  paint();
  globalThis.window?.addEventListener?.('pf:business-switch-failed', restoreSummary);
  if (globalThis.MutationObserver && root.ownerDocument?.body) {
    mountObserver = new MutationObserver(() => {
      if (!state.disposed && (root.isConnected === false || !root.querySelector('[data-business-hub]'))) { state.disposed = true; state.disposeChildren(); }
    });
    mountObserver.observe(root.ownerDocument.body, { childList: true, subtree: true });
  }
  if (remote && state.section !== "channels") void refresh({ refreshSummary: false });
  return { dispose() { state.disposed = true; state.disposeChildren(); }, refresh };
}
