import {
  store, uid, visible, moneyView, todaysPlan, currentWs, wsName, pushActivity,
  workspaceStorageGetItem, workspaceStorageSetItem, session, ctx, currentTenantId,
} from "./store.js?v=phantom-live-20261206-288";
import { mountWorkforceQueue } from "./workforce-queue.js?v=phantom-live-20261206-288";
import {
  brainContractAttentionItems, cachedBrainContract, cachedOrganizationPulse,
  loadBrainContract, loadOrganizationPulse, organizationPulseState,
} from "./organizationpulse.js?v=phantom-live-20261206-288";

const PLANNER_ITEMS_KEY = "pf.aiPlanner.items.v1";
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const isoDay = (date = new Date()) => date.toISOString().slice(0, 10);
const addDays = (base, days) => {
  const date = new Date(base);
  date.setDate(date.getDate() + days);
  return date;
};
const plannerRuntime = { notice: "", tone: "", running: false };
const plannerViews = new WeakMap();
let plannerRuntimeScope = null;
const plannerScope = () => ({ tenantId: currentTenantId(), token: session.token(), identity: ctx.session, sessionId: ctx.session?.sessionId || '' });
const samePlannerScope = (a, b) => a && b && a.tenantId === b.tenantId && a.token === b.token && a.identity === b.identity && a.sessionId === b.sessionId;
const assertPlannerScope = scope => { if (!samePlannerScope(scope, plannerScope())) throw Object.assign(new Error('Workspace or sign-in changed.'), { name: 'AbortError' }); };

function authHeaders(json = false, scope = plannerScope()) {
  const { token, sessionId, tenantId } = scope;
  return {
    "x-phantomforce-business": tenantId,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(sessionId ? { "x-phantomforce-session": sessionId } : {}),
    ...(json ? { "Content-Type": "application/json" } : {}),
  };
}

async function plannerApi(path, options = {}, scope = plannerScope()) {
  assertPlannerScope(scope);
  const response = await fetch(path, { ...options, headers: { ...(options.headers || {}), ...authHeaders(Boolean(options.body), scope) } });
  assertPlannerScope(scope);
  const payload = await response.json().catch(() => ({}));
  assertPlannerScope(scope);
  if (!response.ok) throw new Error(typeof payload?.error === "string" ? payload.error : `Operation failed (${response.status}).`);
  return payload;
}

function hydratePlannerIntelligence(paint, { force = false, isCurrent = () => true } = {}) {
  const state = organizationPulseState();
  if (!session.token() || plannerRuntime.running) return;
  const needsLoad = force || !cachedOrganizationPulse() || !cachedBrainContract();
  if (!needsLoad || state.status === "loading" || state.brainContractStatus === "loading") return;
  plannerRuntime.running = true;
  Promise.all([
    loadOrganizationPulse({ force }).catch(() => null),
    loadBrainContract({ force }).catch(() => null),
  ]).finally(() => {
    if (!isCurrent()) return;
    plannerRuntime.running = false;
    paint();
  });
}

function loadPlannerItems() {
  try {
    const parsed = JSON.parse(workspaceStorageGetItem(PLANNER_ITEMS_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function savePlannerItems(items) {
  workspaceStorageSetItem(PLANNER_ITEMS_KEY, JSON.stringify(items.slice(0, 120)));
}

function startOfWeek(date = new Date()) {
  const d = new Date(date);
  const day = d.getDay() || 7;
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - day + 1);
  return d;
}

function dueToday(record = {}) {
  const raw = record.due || record.date || record.scheduledAt || record.at;
  if (!raw) return false;
  return isoDay(new Date(raw)) <= isoDay();
}

function plannerSignals() {
  const approvals = visible(store.state.approvals || []).filter((item) => item.status === "pending");
  const leads = visible(store.state.leads || []).filter((lead) => ["new", "follow-up"].includes(lead.status || "new"));
  const tasks = visible(store.state.tasks || []).filter((task) => ["new", "working"].includes(task.status || "new"));
  const finance = moneyView();
  const automations = visible(store.state.agents || []).filter((agent) => agent.kind === "automation");
  return {
    approvals,
    leads,
    tasks,
    finance,
    automations,
    dueLeads: leads.filter(dueToday),
    dueTasks: tasks.filter(dueToday),
    activeAutomations: automations.filter((agent) => agent.status === "active"),
    stockAutomations: automations.filter((agent) => agent.stock || agent.source === "Stock automation"),
  };
}

function aiPrepQueue(signals) {
  const items = [];
  if (signals.approvals.length) items.push({
    id: "approvals",
    title: "Prepare approval decisions",
    detail: `${signals.approvals.length} pending item${signals.approvals.length === 1 ? "" : "s"} need owner review before anything external happens.`,
    open: "approvals",
    priority: "high",
  });
  if (signals.dueLeads.length) items.push({
    id: "crm",
    title: "Prep CRM follow-ups",
    detail: `${signals.dueLeads.length} lead${signals.dueLeads.length === 1 ? "" : "s"} are due now. Draft the next touch before they cool off.`,
    open: "leads",
    priority: "high",
  });
  if (signals.finance.uncategorizedCount) items.push({
    id: "accounting",
    title: "Clean accounting categories",
    detail: `${signals.finance.uncategorizedCount} transaction${signals.finance.uncategorizedCount === 1 ? "" : "s"} still need categories or receipt context.`,
    open: "money",
    priority: "medium",
  });
  if (signals.dueTasks.length) items.push({
    id: "tasks",
    title: "Review local task drafts",
    detail: `${signals.dueTasks.length} task${signals.dueTasks.length === 1 ? "" : "s"} are saved locally. Review them as planning drafts.`,
    open: "workforce",
    priority: "medium",
  });
  if (!signals.activeAutomations.length) items.push({
    id: "automations",
    title: "Review automation setup",
    detail: "No active automation configuration appears in these saved browser records. Open Automations to verify available runtime.",
    open: "automation",
    priority: "high",
  });
  items.push({
    id: "weekly",
    title: "Draft the week plan",
    detail: "Reserve time for owner approvals, CRM hygiene, accounting review, content prep, and website checks.",
    open: "planner",
    priority: "normal",
  });
  return items.slice(0, 6);
}

function attentionQueue(localItems, { ownerOperator = false } = {}) {
  const serverItems = brainContractAttentionItems().map((item) => ({
    id: item.signal?.id || `server:${item.title}`,
    title: item.title,
    detail: item.signal?.whatHappened || item.sub,
    kind: item.signal?.department || "AI signal",
    open: item.open,
    source: "Live organization brain",
    aiAction: item.signal?.canPhantomHandle ? "handle" : "prepare",
    approvalRequired: item.signal?.approvalRequired === true,
    repairId: ownerOperator && String(item.signal?.id || "").startsWith("opportunity:automation-failing:")
      ? String(item.signal.id).replace("opportunity:automation-failing:", "")
      : "",
    retryFailedRuns: item.signal?.id === "opportunity:runs-failed",
  }));
  const local = localItems.map((item) => ({ ...item, title: item.text, source: "Workspace record" }));
  const seen = new Set();
  return [...local, ...serverItems].filter((item) => {
    const key = `${String(item.open || "").toLowerCase()}:${String(item.title || "").toLowerCase()}`;
    if (!item.title || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 12);
}

function operatorPrompt(items, mode = "single") {
  const scope = items.map((item, index) => `${index + 1}. [${item.kind || "attention"}] ${item.title}${item.detail ? ` — ${item.detail}` : ""}${item.approvalRequired ? " [APPROVAL OR OWNER ACTION REQUIRED]" : ""}`).join("\n");
  return `Operate this PhantomForce attention ${mode === "bulk" ? "queue" : "item"} end to end for organization ${wsName(currentWs())}.\n\n${scope}\n\nDo every safe internal step you can now: inspect real workspace state, repair retryable internal failures, organize work, draft missing material, and verify the result. Never claim completion without a receipt or a real record change. Do not send, publish, deploy, spend, delete, change credentials, or approve on the owner's behalf. Prepare those consequential steps completely and leave one clear approval card for the owner. Finish with a compact monitor report: completed, still running, needs approval, and blocked with the exact reason.`;
}

function manualAttentionAction(item) {
  const now = new Date().toISOString();
  if (item.manualAction === "done") {
    const task = (store.state.tasks || []).find((record) => record.id === item.recordId);
    if (!task) return false;
    task.status = "done";
    task.completedAt = now;
    task.updatedAt = now;
    pushActivity("Planner", `marked local task draft "${task.title}" done.`, currentWs());
    store.save();
    return true;
  }
  if (item.manualAction === "follow-up-done") {
    const lead = (store.state.leads || []).find((record) => record.id === item.recordId);
    if (!lead) return false;
    lead.status = "follow-up";
    lead.lastContactAt = now;
    lead.due = isoDay(addDays(new Date(), 7));
    lead.next = "Review the next touch in one week";
    pushActivity("Planner", `recorded a local follow-up note for ${lead.name}.`, currentWs());
    store.save();
    return true;
  }
  return false;
}

async function retryFailedRuns(scope) {
  assertPlannerScope(scope);
  const pulse = cachedOrganizationPulse();
  const failed = pulse?.agentRuns?.available
    ? (pulse.agentRuns.recent || []).filter((run) => run.state === "failed")
    : [];
  const results = await Promise.allSettled(failed.map((run) => plannerApi(`/phantom-ai/runs/${encodeURIComponent(run.id)}/retry`, { method: "POST" }, scope)));
  assertPlannerScope(scope);
  return { attempted: failed.length, succeeded: results.filter((result) => result.status === "fulfilled").length };
}

async function runDirectRepair(item, scope) {
  if (item.repairId) {
    await plannerApi(`/phantom-ai/automations/${encodeURIComponent(item.repairId)}/run`, { method: "POST" }, scope);
    return "Workflow rerun request accepted. Check its run result before treating the work as complete.";
  }
  if (item.retryFailedRuns) {
    const result = await retryFailedRuns(scope);
    return result.attempted
      ? `${result.succeeded}/${result.attempted} retry request${result.attempted === 1 ? "" : "s"} accepted. Check the saved run results.`
      : "No retryable failed runs remain.";
  }
  return "";
}

function attentionCard(item) {
  const directRepair = item.repairId || item.retryFailedRuns;
  const manual = item.manualAction === "done" || item.manualAction === "follow-up-done";
  return `<article class="planner-attention-card ${item.approvalRequired ? "needs-approval" : "can-run"}">
    <div class="planner-attention-copy">
      <small>${esc(item.kind || "signal")} · ${esc(item.source || "Phantom")}</small>
      <b>${esc(item.title)}</b>
      <p>${esc(item.detail || "Phantom has enough context to prepare the next safe step.")}</p>
      <span>${item.approvalRequired ? "Existing approval gate" : "Preparation or an explicit request is needed"}</span>
    </div>
    <div class="planner-attention-actions">
      ${directRepair ? `<button class="btn btn-primary" type="button" data-pl-repair="${esc(item.id)}">${item.retryFailedRuns ? "Request retries" : "Request rerun"}</button>` : `<button class="btn btn-primary" type="button" data-pl-ai="${esc(item.id)}">Request preparation</button>`}
      ${manual ? `<button class="btn btn-quiet" type="button" data-pl-manual="${esc(item.id)}">${item.manualAction === "done" ? "Mark local draft done" : "Record local follow-up note"}</button>` : ""}
      <button class="btn btn-quiet" type="button" data-open-ws="${esc(item.open || "phantomai")}">Open</button>
    </div>
  </article>`;
}

function metricCard(label, value, sub) {
  return `<span><b>${esc(value)}</b><i>${esc(label)}</i><em>${esc(sub)}</em></span>`;
}

function automationBundleCard(agent) {
  const enabled = agent.status === "active";
  const jobs = Array.isArray(agent.jobs) ? agent.jobs : [];
  return `<article class="planner-auto-card ${enabled ? "is-on" : "is-off"}">
    <div>
      <small>${esc(agent.family || "Automation")} · ${esc(agent.cadence || "Scheduled")}</small>
      <b>${esc(agent.name)}</b>
      <p>${esc(agent.mission || "")}</p>
    </div>
    <ul>${jobs.slice(0, 5).map((job) => `<li>${esc(job)}</li>`).join("")}</ul>
    <em>${enabled ? "Enabled" : "Off"} · ${esc(agent.safeMode || "approval-gated")}</em>
  </article>`;
}

function plannerItemCard(item) {
  return `<article class="planner-item ${item.status === "done" ? "is-done" : ""}">
    <div>
      <small>${esc(item.type || "Plan")} · ${esc(item.priority || "normal")}</small>
      <b>${esc(item.title)}</b>
      ${item.notes ? `<p>${esc(item.notes)}</p>` : ""}
    </div>
    <div class="planner-item-actions">
      <button class="btn btn-quiet" type="button" data-pl-done="${esc(item.id)}">${item.status === "done" ? "Reopen local draft" : "Mark local draft done"}</button>
      <button class="btn btn-quiet" type="button" data-pl-delete="${esc(item.id)}">Remove</button>
    </div>
  </article>`;
}

function weekBoard(items, signals) {
  const start = startOfWeek();
  const taskEvents = [...signals.tasks, ...signals.leads].map((item) => ({
    id: item.id,
    date: item.due || item.date || item.at,
    title: item.title || item.name || item.next || "Business item",
    type: item.name ? "CRM" : "Local task draft",
  })).filter((item) => item.date);
  return `<section class="planner-card planner-week">
    <div class="planner-card-head">
      <div><p>AI week board</p><h3>What Phantom should keep in view</h3></div>
      <button class="btn btn-quiet" type="button" data-open-ws="automation">Automation coverage</button>
    </div>
    <div class="planner-days">
      ${Array.from({ length: 7 }, (_, index) => {
        const day = addDays(start, index);
        const key = isoDay(day);
        const dayItems = items.filter((item) => item.date === key);
        const records = taskEvents.filter((item) => isoDay(new Date(item.date)) === key);
        return `<div class="planner-day ${key === isoDay() ? "is-today" : ""}">
          <header><b>${day.toLocaleDateString(undefined, { weekday: "short" })}</b><span>${day.getDate()}</span></header>
          <div>
            ${[...dayItems.map((item) => ({ title: item.title, type: item.type || "Plan" })), ...records].slice(0, 4).map((item) => `<p><b>${esc(item.type)}</b>${esc(item.title)}</p>`).join("") || `<i>Open planning space</i>`}
          </div>
        </div>`;
      }).join("")}
    </div>
  </section>`;
}

function plannerForm() {
  return `<section class="planner-card planner-add">
    <div class="planner-card-head"><div><p>Local browser draft</p><h3>Add a planning block</h3></div></div>
    <form data-pl-form>
      <label>Title<input data-pl-title required placeholder="Review ChicagoShots follow-ups" /></label>
      <label>Type<select data-pl-type><option>Focus</option><option>CRM</option><option>Accounting</option><option>Security</option><option>Content</option><option>Website</option></select></label>
      <label>Date<input data-pl-date type="date" value="${isoDay()}" /></label>
      <label>Priority<select data-pl-priority><option>normal</option><option>medium</option><option>high</option></select></label>
      <label class="planner-wide">Notes<textarea data-pl-notes placeholder="What should Phantom prepare, watch, or summarize?"></textarea></label>
      <button class="btn btn-primary" type="submit">Save plan block</button>
    </form>
  </section>`;
}

export function renderPlanner(el, opts = {}) {
  const scope = plannerScope();
  if (!samePlannerScope(plannerRuntimeScope, scope)) { Object.assign(plannerRuntime, { notice: '', tone: '', running: false }); plannerRuntimeScope = scope; }
  let view = plannerViews.get(el);
  if (view && (!samePlannerScope(view.scope, scope) || !view.host.isConnected)) { view.controller?.destroy(); plannerViews.delete(el); view = null; }
  if (!view) { view = { scope, host: el.ownerDocument.createElement('div'), controller: null, options: opts, initialConsumed: false }; plannerViews.set(el, view); }
  view.options = opts;
  const current = () => plannerViews.get(el) === view && el.isConnected && samePlannerScope(scope, plannerScope()) && (view.options.isActive?.() ?? true);
  const notify = opts.notify || (() => {});
  const paint = () => { if (current()) renderPlanner(el, view.options); };
  const items = loadPlannerItems();
  const signals = plannerSignals();
  const prep = aiPrepQueue(signals);
  const plan = todaysPlan();
  const attention = attentionQueue(plan, { ownerOperator: opts.isOwnerOperator === true });
  const pulse = cachedOrganizationPulse();
  const serverRunning = pulse?.agentRuns?.available === true && Number.isSafeInteger(pulse.agentRuns.running) && pulse.agentRuns.running >= 0 ? pulse.agentRuns.running : null;
  const aiReady = typeof opts.runAI === "function";
  const workspaceLabel = wsName(currentWs());

  view.host.remove();
  el.innerHTML = `<div class="planner"><div data-pl-taskdesk></div>
    <section class="planner-hero">
      <div>
        <p>AI planner · ${esc(workspaceLabel)}</p>
        <h2>Plan the next step. Keep saved work visible.</h2>
        <span>Manage saved workspace tasks above, review retrieved signals, and prepare explicit requests. Provider actions keep their existing approval gates.</span>
      </div>
      <div class="planner-metrics">
        ${metricCard("Saved attention items", attention.length, "browser records and retrieved snapshots")}
        ${metricCard("Reported running", serverRunning === null ? "Unknown" : serverRunning, serverRunning === null ? "Live activity not verified" : "last retrieved run snapshot")}
        ${metricCard("Saved approvals", signals.approvals.length, "saved entries; current approval is checked separately")}
        ${metricCard("Configured automations", signals.activeAutomations.length, "configuration is not proof of execution")}
      </div>
    </section>
    <section class="planner-autopilot ${attention.length ? "has-work" : "is-clear"}" aria-label="Phantom Autopilot">
      <div class="planner-autopilot-state"><span class="planner-autopilot-orb" aria-hidden="true"></span><div><p>Review saved signals</p><h3>${attention.length ? `${attention.length} item${attention.length === 1 ? "" : "s"} to review` : "No items in this snapshot"}</h3><span>Recommendations are not completed work. App connections and execution are checked separately.</span></div></div>
      <div class="planner-autopilot-actions">
        <button class="btn btn-primary" type="button" data-pl-run-all ${!attention.length || !aiReady || plannerRuntime.running ? "disabled" : ""}>${plannerRuntime.running ? "Working…" : "Request next steps"}</button>
        <button class="btn btn-quiet" type="button" data-pl-refresh ${plannerRuntime.running ? "disabled" : ""}>Refresh snapshots</button>
      </div>
    </section>
    ${plannerRuntime.notice ? `<div class="planner-operation-notice is-${esc(plannerRuntime.tone || "info")}" role="status">${esc(plannerRuntime.notice)}</div>` : ""}
    <section class="planner-grid">
      <div class="planner-main">
        <section class="planner-card planner-brief">
          <div class="planner-card-head">
            <div><p>Saved recommendations</p><h3>Items to review</h3></div>
            <span class="planner-live-state"><i></i>${pulse ? "Retrieved organization snapshot" : "Organization snapshot not checked"}</span>
          </div>
          <div class="planner-brief-list planner-attention-list">
            ${attention.length ? attention.map(attentionCard).join("") : `<div class="planner-clear"><b>No recommendations in the current snapshot.</b><span>This does not verify that all work is complete or that app connections are ready.</span></div>`}
          </div>
        </section>
        ${weekBoard(items, signals)}
        <section class="planner-card">
          <div class="planner-card-head"><div><p>Saved automation configuration</p><h3>Configuration records for this workspace</h3></div><button class="btn btn-quiet" type="button" data-open-ws="automation">Open Automations</button></div>
          <div class="planner-auto-grid">${signals.stockAutomations.length ? signals.stockAutomations.map(automationBundleCard).join("") : '<p class="planner-empty">No saved bundles appear here. Check Automations for current setup and execution.</p>'}</div>
        </section>
      </div>
      <aside class="planner-side">
        <section class="planner-card">
          <div class="planner-card-head"><div><p>AI prep queue</p><h3>What Phantom would prepare next</h3></div></div>
          <div class="planner-prep-list">
            ${prep.map((item) => `<article><small>${esc(item.priority)}</small><b>${esc(item.title)}</b><p>${esc(item.detail)}</p><div><button class="btn btn-quiet" type="button" data-open-ws="${esc(item.open)}">Open</button><button class="btn btn-quiet" type="button" data-pl-suggest="${esc(item.id)}">Plan it</button><button class="btn btn-primary" type="button" data-pl-prep-ai="${esc(item.id)}" ${!aiReady ? "disabled" : ""}>AI prepare</button></div></article>`).join("")}
          </div>
        </section>
        ${plannerForm()}
        <section class="planner-card">
          <div class="planner-card-head"><div><p>Local planning drafts</p><h3>Browser workspace blocks</h3></div></div>
          <div class="planner-item-list">${items.length ? items.map(plannerItemCard).join("") : `<p class="planner-empty">No local planning drafts saved. These browser blocks are separate from the durable task list above.</p>`}</div>
        </section>
      </aside>
    </section>
  </div>`;

  el.querySelector("[data-pl-refresh]")?.addEventListener("click", () => {
    if (!current()) return;
    plannerRuntime.notice = "Rechecking live records, system health, and the organization brain…";
    plannerRuntime.tone = "info";
    hydratePlannerIntelligence(paint, { force: true, isCurrent: current });
    paint();
  });

  el.querySelector("[data-pl-run-all]")?.addEventListener("click", async () => {
    if (!current() || !attention.length || !aiReady || plannerRuntime.running) return;
    plannerRuntime.running = true;
    plannerRuntime.notice = `Requesting next steps for ${attention.length} saved attention item${attention.length === 1 ? "" : "s"}. Consequential actions still require approval.`;
    plannerRuntime.tone = "working";
    paint();
    const direct = attention.filter((item) => item.repairId || item.retryFailedRuns);
    const directResults = await Promise.allSettled(direct.map(item => runDirectRepair(item, scope)));
    if (!current()) return;
    const repaired = directResults.filter((result) => result.status === "fulfilled").length;
    const queued = opts.runAI(operatorPrompt(attention, "bulk"), { autoSubmit: true, source: "Needs attention" });
    plannerRuntime.running = false;
    plannerRuntime.notice = `${repaired ? `${repaired} retryable system item${repaired === 1 ? "" : "s"} requests accepted. ` : ""}${queued ? "Preparation was requested. Check the resulting records before treating work as complete." : "Open PhantomBot to review the preparation request."}`;
    plannerRuntime.tone = queued ? "success" : "warn";
    pushActivity("Phantom Autopilot", `started a bulk preparation request for ${attention.length} attention item${attention.length === 1 ? "" : "s"}.`, currentWs());
    store.save();
  });

  el.querySelectorAll("[data-pl-ai]").forEach((button) => {
    button.onclick = () => {
      if (!current()) return;
      const item = attention.find((candidate) => candidate.id === button.dataset.plAi);
      if (!item || !aiReady) return;
      opts.runAI(operatorPrompt([item]), { autoSubmit: true, source: "Needs attention" });
    };
  });

  el.querySelectorAll("[data-pl-prep-ai]").forEach((button) => {
    button.onclick = () => {
      if (!current()) return;
      const item = prep.find((candidate) => candidate.id === button.dataset.plPrepAi);
      if (!item || !aiReady) return;
      opts.runAI(operatorPrompt([{ ...item, kind: "AI prep", source: "Planner recommendation", aiAction: "prepare" }]), { autoSubmit: true, source: "AI prep queue" });
    };
  });

  el.querySelectorAll("[data-pl-manual]").forEach((button) => {
    button.onclick = () => {
      if (!current()) return;
      const item = attention.find((candidate) => candidate.id === button.dataset.plManual);
      if (!item || !manualAttentionAction(item)) return;
      plannerRuntime.notice = `Updated the local browser record for “${item.title}”.`;
      plannerRuntime.tone = "success";
      notify("Planner", plannerRuntime.notice);
      paint();
    };
  });

  el.querySelectorAll("[data-pl-repair]").forEach((button) => {
    button.onclick = async () => {
      if (!current()) return;
      const item = attention.find((candidate) => candidate.id === button.dataset.plRepair);
      if (!item || plannerRuntime.running) return;
      plannerRuntime.running = true;
      plannerRuntime.notice = `Repairing “${item.title}”…`;
      plannerRuntime.tone = "working";
      paint();
      try {
        const result = await runDirectRepair(item, scope);
        if (!current()) return;
        plannerRuntime.notice = result;
        plannerRuntime.tone = "success";
        await Promise.all([loadOrganizationPulse({ force: true }).catch(() => null), loadBrainContract({ force: true }).catch(() => null)]);
      } catch (error) {
        if (!current()) return;
        plannerRuntime.notice = error instanceof Error ? error.message : "The rerun request could not be verified.";
        plannerRuntime.tone = "warn";
      } finally {
        if (!current()) return;
        plannerRuntime.running = false;
        paint();
      }
    };
  });

  el.querySelector("[data-pl-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!current()) return;
    const item = {
      id: uid("plan"),
      title: el.querySelector("[data-pl-title]")?.value.trim().slice(0, 120) || "Planner block",
      type: el.querySelector("[data-pl-type]")?.value || "Focus",
      date: el.querySelector("[data-pl-date]")?.value || isoDay(),
      priority: el.querySelector("[data-pl-priority]")?.value || "normal",
      notes: el.querySelector("[data-pl-notes]")?.value.trim().slice(0, 500) || "",
      status: "open",
      createdAt: new Date().toISOString(),
    };
    savePlannerItems([item, ...items]);
    pushActivity("Planner", `saved plan block "${item.title}".`, currentWs());
    notify("Planner", `Saved "${item.title}".`);
    paint();
  });

  el.querySelectorAll("[data-pl-suggest]").forEach((btn) => {
    btn.onclick = () => {
      if (!current()) return;
      const suggestion = prep.find((item) => item.id === btn.dataset.plSuggest);
      if (!suggestion) return;
      const item = {
        id: uid("plan"),
        title: suggestion.title,
        type: "AI prep",
        date: isoDay(),
        priority: suggestion.priority,
        notes: suggestion.detail,
        status: "open",
        createdAt: new Date().toISOString(),
      };
      savePlannerItems([item, ...items]);
      pushActivity("Planner", `queued AI prep block "${item.title}".`, currentWs());
      notify("Planner", `Queued "${item.title}".`);
      paint();
    };
  });

  el.querySelectorAll("[data-pl-done]").forEach((btn) => {
    btn.onclick = () => {
      if (!current()) return;
      const next = items.map((item) => item.id === btn.dataset.plDone ? { ...item, status: item.status === "done" ? "open" : "done", updatedAt: new Date().toISOString() } : item);
      savePlannerItems(next);
      paint();
    };
  });
  el.querySelectorAll("[data-pl-delete]").forEach((btn) => {
    btn.onclick = () => {
      if (!current()) return;
      savePlannerItems(items.filter((item) => item.id !== btn.dataset.plDelete));
      paint();
    };
  });
  el.querySelector('[data-pl-taskdesk]')?.appendChild(view.host);
  if (!view.controller && /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/u.test(scope.tenantId)) view.controller = mountWorkforceQueue(view.host, {
    tasksOnly: true, tenantId: scope.tenantId, getTenant: currentTenantId, getToken: () => session.token(), getSessionId: () => ctx.session?.sessionId || '', getIdentity: () => ctx.session,
    isActive: current,
    canManage: () => Boolean(ctx.session?.database && ctx.session.orgId === scope.tenantId && ['owner', 'admin'].includes(ctx.session.orgRole)),
    onNavigate: route => { if (current()) view.options.onNavigate?.(route); },
    onOpenWorkflow: ref => { if (current()) view.options.onOpenWorkflow?.(ref); },
    onTasksSnapshot: value => { if (current()) view.options.onTasksSnapshot?.(value); },
  });
  if (!view.controller) view.host.textContent = 'Choose an authorized workspace to read saved tasks.';
  if (!view.initialConsumed && opts.initialTaskFocus) { view.initialConsumed = true; view.controller?.focusTask(opts.initialTaskFocus, { isCurrent: opts.isTaskFocusCurrent }); }
  hydratePlannerIntelligence(paint, { isCurrent: current });
  return Object.freeze({ refreshTasks: () => current() && view.controller?.refreshTasks(), focusTask: (ref, options) => current() && view.controller?.focusTask(ref, options), destroy() { if (plannerViews.get(el) === view) { view.controller?.destroy(); plannerViews.delete(el); } } });
}
